import type { Request, Response } from 'express'
import {
  deleteOwnApplication,
  getApplicationById,
  getJob,
  listCollegeApplications,
  listOwnApplications,
  mapApplicationRow,
  mapApplicationWithJobRow,
  updateApplicationStatus,
  type ApplicationRow,
  type ApplicationStatus,
  type ApplicationWithJobRow,
  type JobRow,
} from '../services/jobs.service.js'
import { sendDbError, sendError } from '../utils/http.js'
import { validateApplicationStatus } from '../utils/jobValidation.js'
import { getServiceWriteClient } from '../utils/serviceWriteClient.js'
import { recordAuditLog } from '../services/audit.service.js'
import { notify } from '../services/notifications.service.js'

// Express 5 may type route params as string | string[]; this API only accepts a
// single id segment.
function routeId(req: Request): string {
  const raw = req.params.id
  return typeof raw === 'string' ? raw : ''
}

// Bounded pagination for officer-facing lists. Defaults keep the existing
// response shape (a plain array) while capping how much a single request can
// pull, so a large college cannot turn one call into an unbounded table scan.
const DEFAULT_PAGE_SIZE = 200
const MAX_PAGE_SIZE = 500

function parsePage(req: Request): { limit: number; offset: number } {
  const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : NaN
  const rawOffset = typeof req.query.offset === 'string' ? Number(req.query.offset) : NaN
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_PAGE_SIZE)
    : DEFAULT_PAGE_SIZE
  const offset = Number.isFinite(rawOffset) ? Math.max(Math.trunc(rawOffset), 0) : 0
  return { limit, offset }
}

const ALLOWED_TRANSITIONS: Record<ApplicationStatus, ApplicationStatus[]> = {
  Applied: ['Under Review', 'Shortlisted', 'Rejected'],
  'Under Review': ['Shortlisted', 'Rejected'],
  Shortlisted: ['Under Review', 'Rejected'],
  Rejected: ['Under Review', 'Shortlisted'],
}

// GET /api/applications — officers list every application for their college.
// The college is filtered explicitly from the verified auth context, and RLS
// independently scopes the rows to jobs owned by that college.
export async function listApplicationsHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }
  if (!auth.collegeId) {
    sendError(res, 403, 'no_college', 'No college is assigned to this account.')
    return
  }

  const { data, error } = await listCollegeApplications(client, auth.collegeId, parsePage(req))
  if (error) {
    sendError(res, 500, 'applications_read_failed', 'Could not load applications.')
    return
  }

  const rows = (data ?? []) as unknown as ApplicationWithJobRow[]
  res.status(200).json(rows.map(mapApplicationWithJobRow))
}

// GET /api/applications/me — the caller's own applications, including a job
// summary when the job is still visible to the student.
export async function listMyApplicationsHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const { data, error } = await listOwnApplications(client, auth.userId)
  if (error) {
    sendError(res, 500, 'applications_read_failed', 'Could not load your applications.')
    return
  }

  const rows = (data ?? []) as unknown as ApplicationWithJobRow[]
  res.status(200).json(rows.map(mapApplicationWithJobRow))
}

// DELETE /api/applications/:id — withdraw an application. The privileged
// writer always includes the verified caller's `student_id` in the filter.
export async function withdrawApplicationHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const applicationId = routeId(req)
  if (!applicationId) {
    sendError(res, 400, 'invalid_id', 'An application id is required.')
    return
  }

  const writer = getServiceWriteClient(req)
  if (!writer) {
    sendError(res, 503, 'write_unavailable', 'Application storage is not configured.')
    return
  }

  const { data, error } = await deleteOwnApplication(writer, applicationId, auth.userId)
  if (error) {
    sendError(res, 500, 'application_withdraw_failed', 'Could not withdraw the application.')
    return
  }
  if (!data) {
    sendError(res, 404, 'application_not_found', 'Application not found.')
    return
  }

  res.status(204).send()
}

// PATCH /api/applications/:id — officers move an applicant between statuses.
// Only the status column is writable, and only for jobs in their own college.
export async function updateApplicationStatusHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }
  if (!auth.collegeId) {
    sendError(res, 403, 'no_college', 'No college is assigned to this account.')
    return
  }

  const body: unknown = req.body
  const status = typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>).status
    : undefined

  if (!validateApplicationStatus(status)) {
    sendError(res, 400, 'validation_error', 'Invalid application status.', {
      fields: { status: 'Status must be Applied, Under Review, Shortlisted or Rejected.' },
    })
    return
  }

  const applicationId = routeId(req)
  if (!applicationId) {
    sendError(res, 400, 'invalid_id', 'An application id is required.')
    return
  }

  const { data: applicationData, error: applicationError } = await getApplicationById(
    client,
    applicationId,
  )
  if (applicationError) {
    sendError(res, 500, 'application_read_failed', 'Could not load the application.')
    return
  }
  if (!applicationData) {
    sendError(res, 404, 'application_not_found', 'Application not found.')
    return
  }

  const application = applicationData as unknown as ApplicationRow

  const { data: jobData, error: jobError } = await getJob(client, application.job_id)
  if (jobError) {
    sendError(res, 500, 'job_read_failed', 'Could not load the job.')
    return
  }
  if (!jobData) {
    sendError(res, 404, 'job_not_found', 'Job not found.')
    return
  }

  const job = jobData as unknown as JobRow
  if (job.college_id !== auth.collegeId) {
    sendError(res, 404, 'job_not_found', 'Job not found for your college.')
    return
  }

  const current = mapApplicationRow(application).status
  if (current === status) {
    res.status(200).json(mapApplicationRow(application))
    return
  }

  if (!ALLOWED_TRANSITIONS[current].includes(status)) {
    sendError(
      res,
      400,
      'invalid_transition',
      `Cannot move an application from ${current} to ${status}.`,
    )
    return
  }

  const writer = getServiceWriteClient(req)
  if (!writer) {
    sendError(res, 503, 'write_unavailable', 'Application storage is not configured.')
    return
  }

  const { data, error } = await updateApplicationStatus(
    writer,
    application.id,
    job.id,
    current,
    status,
  )
  if (error) {
    sendError(res, 500, 'application_update_failed', 'Could not update the application.')
    return
  }
  if (!data) {
    sendError(
      res,
      409,
      'application_changed',
      'The application changed while it was being updated. Reload and try again.',
    )
    return
  }

  const updated = mapApplicationRow(data as unknown as ApplicationRow)

  await recordAuditLog({
    actorId: auth.userId,
    actorRole: auth.role,
    action: 'application_status_updated',
    targetType: 'job_application',
    targetId: application.id,
    metadata: {
      collegeId: auth.collegeId,
      jobId: job.id,
      studentId: application.student_id,
      from: current,
      to: status,
    },
    ipAddress: getClientIp(req),
  })

  // Tell the student their application moved. Only a real transition reaches
  // this point (identical statuses return earlier), so this cannot spam.
  await notify(req, {
    userId: application.student_id,
    type: 'application_status_changed',
    title: `Application ${status.toLowerCase()}`,
    body: `${job.company} — ${job.title} is now ${status}.`,
    payload: { jobId: job.id, applicationId: application.id, status },
    link: 'job-portal',
  })

  res.status(200).json(updated)
}

function getClientIp(req: Request): string | null {
  const forwarded = req.headers?.['x-forwarded-for']
  if (typeof forwarded === 'string') {
    return forwarded.split(',')[0].trim()
  }
  return req.socket?.remoteAddress ?? null
}

// ============================================================================
// OFFICER STUDENT VERIFICATION WORKFLOW
// ============================================================================

// GET /api/applications/students — placement officers list students of their own college
export async function listOfficerStudentsHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  if (!auth) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }
  if (!auth.collegeId) {
    sendError(res, 403, 'no_college', 'No college is assigned to this account.')
    return
  }

  const adminClient = getServiceWriteClient(req)
  if (!adminClient) {
    sendError(res, 503, 'service_unavailable', 'Database service is not configured.')
    return
  }

  try {
    const status = typeof req.query.status === 'string' ? req.query.status : null
    const rawSearch = typeof req.query.search === 'string' ? req.query.search.trim() : ''
    // PostgREST `or()` treats commas and parentheses as syntax, so they are
    // stripped before the term reaches the filter expression.
    const search = rawSearch.replace(/[(),*"\\]/g, ' ').trim()
    const { limit, offset } = parsePage(req)

    let query = adminClient
      .from('profiles')
      .select('id, email, full_name, phone, branch, grad_year, college_id, roll_number, college_verification_status, college_verification_reason, verified_by, verified_at, created_at, updated_at')
      .eq('role', 'student')
      .eq('college_id', auth.collegeId)
      .order('created_at', { ascending: false })

    if (status && ['pending', 'verified', 'rejected'].includes(status)) {
      query = query.eq('college_verification_status', status)
    }

    if (search) {
      const pattern = `%${search}%`
      query = query.or(
        [
          `full_name.ilike.${pattern}`,
          `email.ilike.${pattern}`,
          `branch.ilike.${pattern}`,
          `roll_number.ilike.${pattern}`,
        ].join(','),
      )
    }

    const { data: students, error } = await query.range(offset, offset + limit - 1)
    if (error) {
      sendDbError(res, 500, 'students_read_failed', 'Could not load students.', error)
      return
    }

    res.status(200).json(students ?? [])
  } catch (err) {
    console.error('[officer.students] Failed to list students:', err)
    sendError(res, 500, 'students_error', 'Failed to retrieve students.')
  }
}

// POST /api/applications/students/:id/verify — officer verifies student enrollment for their college
export async function verifyOfficerStudentHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  if (!auth) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }
  if (!auth.collegeId) {
    sendError(res, 403, 'no_college', 'No college is assigned to this account.')
    return
  }

  const studentId = routeId(req)
  if (!studentId) {
    sendError(res, 400, 'invalid_id', 'Student ID is required.')
    return
  }

  const adminClient = getServiceWriteClient(req)
  if (!adminClient) {
    sendError(res, 503, 'service_unavailable', 'Database service is not configured.')
    return
  }

  try {
    const { data: student, error: fetchError } = await adminClient
      .from('profiles')
      .select('id, email, full_name, role, college_id, roll_number, college_verification_status')
      .eq('id', studentId)
      .eq('role', 'student')
      .maybeSingle()

    if (fetchError) {
      sendDbError(res, 500, 'student_read_failed', 'Could not load the student.', fetchError)
      return
    }
    if (!student) {
      sendError(res, 404, 'not_found', 'Student not found.')
      return
    }

    // Strict college isolation: another college's student is reported as
    // "not found" so the endpoint cannot be used to confirm that a given
    // profile exists outside the officer's own college.
    if (student.college_id !== auth.collegeId) {
      sendError(res, 404, 'not_found', 'Student not found.')
      return
    }

    // Check duplicate verified roll number within this college
    if (student.roll_number && student.roll_number.trim()) {
      const cleanRoll = student.roll_number.trim().toLowerCase()
      const { data: duplicateList } = await adminClient
        .from('profiles')
        .select('id, roll_number')
        .eq('college_id', auth.collegeId)
        .eq('role', 'student')
        .eq('college_verification_status', 'verified')
        .neq('id', studentId)

      const hasDuplicate = (duplicateList ?? []).some(
        s => s.roll_number && s.roll_number.trim().toLowerCase() === cleanRoll
      )

      if (hasDuplicate) {
        sendError(
          res,
          409,
          'duplicate_roll_number',
          `Roll number '${student.roll_number}' is already verified for another student in your college.`
        )
        return
      }
    }

    const now = new Date().toISOString()
    const { data: updated, error: updateError } = await adminClient
      .from('profiles')
      .update({
        college_verification_status: 'verified',
        college_verification_reason: null,
        verified_by: auth.userId,
        verified_at: now,
      })
      .eq('id', studentId)
      .eq('college_id', auth.collegeId)
      .select('id, email, full_name, college_id, roll_number, college_verification_status, college_verification_reason, verified_by, verified_at')
      .single()

    if (updateError || !updated) {
      sendDbError(res, 500, 'verification_failed', 'Could not verify the student.', updateError)
      return
    }

    await recordAuditLog({
      actorId: auth.userId,
      actorRole: auth.role,
      action: 'student_college_verified',
      targetType: 'student',
      targetId: studentId,
      metadata: { collegeId: auth.collegeId, rollNumber: student.roll_number },
      ipAddress: getClientIp(req),
    })

    res.status(200).json(updated)
  } catch (err) {
    console.error('[officer.students] Verification error:', err)
    sendError(res, 500, 'verification_error', 'An unexpected error occurred during verification.')
  }
}

// POST /api/applications/students/:id/reject — officer rejects student college verification
export async function rejectOfficerStudentHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  if (!auth) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }
  if (!auth.collegeId) {
    sendError(res, 403, 'no_college', 'No college is assigned to this account.')
    return
  }

  const studentId = routeId(req)
  if (!studentId) {
    sendError(res, 400, 'invalid_id', 'Student ID is required.')
    return
  }

  const adminClient = getServiceWriteClient(req)
  if (!adminClient) {
    sendError(res, 503, 'service_unavailable', 'Database service is not configured.')
    return
  }

  try {
    const { data: student, error: fetchError } = await adminClient
      .from('profiles')
      .select('id, email, full_name, role, college_id')
      .eq('id', studentId)
      .eq('role', 'student')
      .maybeSingle()

    if (fetchError) {
      sendDbError(res, 500, 'student_read_failed', 'Could not load the student.', fetchError)
      return
    }
    if (!student) {
      sendError(res, 404, 'not_found', 'Student not found.')
      return
    }

    if (student.college_id !== auth.collegeId) {
      sendError(res, 404, 'not_found', 'Student not found.')
      return
    }

    const { reason } = req.body ?? {}
    const rejectionReason = typeof reason === 'string' && reason.trim()
      ? reason.trim()
      : 'Enrollment verification rejected by college placement officer.'

    const now = new Date().toISOString()
    const { data: updated, error: updateError } = await adminClient
      .from('profiles')
      .update({
        college_verification_status: 'rejected',
        college_verification_reason: rejectionReason,
        verified_by: auth.userId,
        verified_at: now,
      })
      .eq('id', studentId)
      .eq('college_id', auth.collegeId)
      .select('id, email, full_name, college_id, roll_number, college_verification_status, college_verification_reason, verified_by, verified_at')
      .single()

    if (updateError || !updated) {
      sendDbError(res, 500, 'rejection_failed', 'Could not record the rejection.', updateError)
      return
    }

    await recordAuditLog({
      actorId: auth.userId,
      actorRole: auth.role,
      action: 'student_college_rejected',
      targetType: 'student',
      targetId: studentId,
      metadata: { collegeId: auth.collegeId, reason: rejectionReason },
      ipAddress: getClientIp(req),
    })

    res.status(200).json(updated)
  } catch (err) {
    console.error('[officer.students] Rejection error:', err)
    sendError(res, 500, 'rejection_error', 'An unexpected error occurred during rejection.')
  }
}
