import type { AppRole } from '../types/auth.js'

// Columns a client is allowed to change, and for which role. Role and college
// membership are deliberately absent: they are protected by the
// `profiles_enforce_immutable_fields` trigger and can only be changed by an
// administrator using the service role.
interface TextFieldSpec {
  kind: 'text'
  column: string
  maxLength: number
  required: boolean
  roles: AppRole[]
}

interface NumberFieldSpec {
  kind: 'number'
  column: string
  min: number
  max: number
  /** Decimal places retained. CGPA is stored numeric(4,2). */
  scale: number
  /** Integer columns reject fractional input instead of rounding silently. */
  integer: boolean
  required: boolean
  roles: AppRole[]
}

type FieldSpec = TextFieldSpec | NumberFieldSpec

const FIELD_SPECS: Record<string, FieldSpec> = {
  fullName: { kind: 'text', column: 'full_name', maxLength: 120, required: true, roles: ['student', 'placement-officer'] },
  phone: { kind: 'text', column: 'phone', maxLength: 32, required: false, roles: ['student', 'placement-officer'] },
  branch: { kind: 'text', column: 'branch', maxLength: 80, required: false, roles: ['student'] },
  gradYear: { kind: 'text', column: 'grad_year', maxLength: 20, required: false, roles: ['student'] },
  cgpa: {
    kind: 'number',
    column: 'cgpa',
    min: 0,
    max: 10,
    scale: 2,
    integer: false,
    required: false,
    roles: ['student'],
  },
  activeBacklogs: {
    kind: 'number',
    column: 'active_backlogs',
    min: 0,
    max: 100,
    scale: 0,
    integer: true,
    required: false,
    roles: ['student'],
  },
  designation: { kind: 'text', column: 'designation', maxLength: 120, required: false, roles: ['placement-officer'] },
  department: { kind: 'text', column: 'department', maxLength: 120, required: false, roles: ['placement-officer'] },
}

// Fields a client might try to send that are owned by the database or an
// administrator. They are rejected explicitly so a "silent ignore" can never
// mask a client-side bug or an attempted privilege change.
const PROTECTED_FIELDS = new Set([
  'id',
  'role',
  'collegeId',
  'collegeName',
  'email',
  'createdAt',
  'updatedAt',
])

export type ProfilePatch = Record<string, string | number | null>

export type ValidationResult =
  | { ok: true; value: ProfilePatch }
  | { ok: false; message: string; fields: Record<string, string> }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Accept either a JSON number or a numeric string, because form inputs post
// strings. Anything else (booleans, arrays, objects, NaN) is rejected.
function readNumericInput(raw: unknown): number | null | undefined {
  if (raw === null) return null
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

// Validate and normalise a PATCH /api/profile body against the caller's role.
// Returns a map of database column -> value, containing only approved columns.
export function validateProfileUpdate(body: unknown, role: AppRole): ValidationResult {
  if (!isPlainObject(body)) {
    return { ok: false, message: 'Request body must be a JSON object.', fields: {} }
  }

  const fields: Record<string, string> = {}
  const patch: ProfilePatch = {}

  for (const [key, raw] of Object.entries(body)) {
    if (PROTECTED_FIELDS.has(key)) {
      fields[key] = 'This field is managed by the system and cannot be changed here.'
      continue
    }

    const spec = FIELD_SPECS[key]
    if (!spec) {
      fields[key] = 'Unknown field.'
      continue
    }

    if (!spec.roles.includes(role)) {
      fields[key] = 'This field is not part of your profile.'
      continue
    }

    if (spec.kind === 'number') {
      const parsed = readNumericInput(raw)
      if (parsed === undefined) {
        fields[key] = 'Must be a number or null.'
        continue
      }
      if (parsed === null) {
        if (spec.required) {
          fields[key] = 'This field is required.'
          continue
        }
        patch[spec.column] = null
        continue
      }
      if (parsed < spec.min || parsed > spec.max) {
        fields[key] = `Must be between ${spec.min} and ${spec.max}.`
        continue
      }
      if (spec.integer && !Number.isInteger(parsed)) {
        fields[key] = 'Must be a whole number.'
        continue
      }
      // Round to the column's stored scale so 7.005 does not trip a DB error.
      const factor = 10 ** spec.scale
      patch[spec.column] = Math.round(parsed * factor) / factor
      continue
    }

    if (raw !== null && typeof raw !== 'string') {
      fields[key] = 'Must be a string or null.'
      continue
    }

    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    const value = trimmed.length > 0 ? trimmed : null

    if (value === null && spec.required) {
      fields[key] = 'This field is required.'
      continue
    }

    if (value !== null && value.length > spec.maxLength) {
      fields[key] = `Must be at most ${spec.maxLength} characters.`
      continue
    }

    patch[spec.column] = value
  }

  if (Object.keys(fields).length > 0) {
    return { ok: false, message: 'One or more fields are invalid.', fields }
  }

  return { ok: true, value: patch }
}
