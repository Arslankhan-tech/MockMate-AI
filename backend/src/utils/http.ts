import type { Response } from 'express'

export interface ErrorBody {
  error: string
  code: string
  fields?: Record<string, string>
}

// Every API error response shares one shape: a human-readable `error`, a stable
// machine `code`, and (for validation failures) per-field `fields`.
export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  extra?: Pick<ErrorBody, 'fields'>,
): void {
  const body: ErrorBody = { error: message, code }
  if (extra?.fields) body.fields = extra.fields
  res.status(status).json(body)
}

// Report a database/provider failure without echoing its internals.
//
// Supabase/PostgREST error messages can contain table names, column names,
// constraint names and sometimes fragments of SQL. They are useful in the
// server log and must never reach the browser, so the full error is logged here
// and only the caller-supplied, user-safe message is returned.
export function sendDbError(
  res: Response,
  status: number,
  code: string,
  message: string,
  cause: unknown,
): void {
  const detail =
    cause && typeof cause === 'object'
      ? {
          code: (cause as { code?: unknown }).code,
          message: (cause as { message?: unknown }).message,
          details: (cause as { details?: unknown }).details,
          hint: (cause as { hint?: unknown }).hint,
        }
      : cause
  console.error(`[mockmate-backend] ${code}:`, detail)
  sendError(res, status, code, message)
}
