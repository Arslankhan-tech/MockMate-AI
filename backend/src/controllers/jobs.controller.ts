import type { Request, Response } from 'express'
import { getOwnProfile } from '../services/profile.service.js'
import {
  createApplication,
  createJob,
  findApplication,
  getJob,
  isUniqueViolation,
  listApplicationsForJob,
  listJobs,
  mapApplicationRow,
  mapJobRow,
  todayISO,
  updateJob,
  type ApplicationRow,
  type JobRow,
} from '../services/jobs.service.js'
import { sendError } from '../utils/http.js'
import {
  eligibilityHttpStatus,
  evaluateJobEligibility,
  type EligibilityReason,
} from '../services/eligibility.service.js'
import { getServiceWriteClient } from '../utils/serviceWriteClient.js'
import {
  publishErrorsFromRow,
  validateJobCreate,
  validateJobUpdate,
} from '../utils/jobValidation.js'
import { recordAuditLog } from '../services/audit.service.js'
import { notify, notifyMany } from '../services/notifications.service.js'

// Express 5 may type route params as string | string[]; this API only accepts a
// single id segment.
function routeId(req: Request): string {
  const raw = req.params.id
  return typeof raw === 'string' ? raw : ''
}

function getClientIp(req: Request): string | null {
  const forwarded = req.headers?.['x-forwarded-for']
  if (typeof forwarded === 'string') {
    return forwarded.split(',')[0].trim()
  }
  return req.socket?.remoteAddress ?? null
}

// Bounded applicant pagination. The response stays a plain array; callers may
// pass ?limit=&offset= and the cap keeps one request from scanning a whole job.
const DEFAULT_APPLICANT_PAGE = 200
const MAX_APPLICANT_PAGE = 500

function parsePage(req: Request): { limit: number; offset: number } {
  const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : NaN
  const rawOffset = typeof req.query.offset === 'string' ? Number(req.query.offset) : NaN
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_APPLICANT_PAGE)
    : DEFAULT_APPLICANT_PAGE
  const offset = Number.isFinite(rawOffset) ? Math.max(Math.trunc(rawOffset), 0) : 0
  return { limit, offset }
}

// GET /api/jobs — students see published jobs; officers see their college's jobs.
export async function listJobsHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const { data, error } = await listJobs(client, auth.role, auth.collegeId)
  if (error) {
    sendError(res, 500, 'jobs_read_failed', 'Could not load jobs.')
    return
  }

  const rows = (data ?? []) as unknown as JobRow[]
  res.status(200).json(rows.map(mapJobRow))
}

// GET /api/jobs/:id — RLS decides whether the caller may see this job.
export async function getJobHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const jobId = routeId(req)
  if (!jobId) {
    sendError(res, 400, 'invalid_id', 'A job id is required.')
    return
  }

  const { data, error } = await getJob(client, jobId)
  if (error) {
    sendError(res, 500, 'job_read_failed', 'Could not load the job.')
    return
  }
  if (!data) {
    sendError(res, 404, 'job_not_found', 'Job not found.')
    return
  }

  res.status(200).json(mapJobRow(data as unknown as JobRow))
}

// POST /api/jobs — placement officers create jobs for their own college.
// `college_id` and `posted_by` always come from the verified auth context.
export async function createJobHandler(req: Request, res: Response): Promise<void> {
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
  const mode =
    typeof body === 'object' && body !== null && (body as Record<string, unknown>).status === 'published'
      ? 'publish'
      : 'draft'

  const parsed = validateJobCreate(body, mode)
  if (!parsed.ok) {
    sendError(res, 400, 'validation_error', parsed.message, { fields: parsed.fields })
    return
  }

  parsed.value.college_id = auth.collegeId
  parsed.value.posted_by = auth.userId

  const { data, error } = await createJob(client, parsed.value)
  if (error) {
    if (error.code === '42501') {
      sendError(res, 403, 'forbidden', 'You cannot create jobs for this college.')
      return
    }
    if (error.code === '23514') {
      sendError(res, 400, 'validation_error', 'One or more values are not allowed.')
      return
    }
    sendError(res, 500, 'job_create_failed', 'Could not create the job.')
    return
  }

  const created = data as unknown as JobRow
  await recordAuditLog({
    actorId: auth.userId,
    actorRole: auth.role,
    action: 'job_created',
    targetType: 'campus_job',
    targetId: created.id,
    metadata: {
      collegeId: auth.collegeId,
      company: created.company,
      title: created.title,
      status: created.status,
    },
    ipAddress: getClientIp(req),
  })

  res.status(201).json(mapJobRow(created))
}

// PATCH /api/jobs/:id — edit a job belonging to the caller's college.
// Scope and status changes cannot be made through this endpoint.
export async function updateJobHandler(req: Request, res: Response): Promise<void> {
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

  const parsed = validateJobUpdate(req.body)
  if (!parsed.ok) {
    sendError(res, 400, 'validation_error', parsed.message, { fields: parsed.fields })
    return
  }

  const jobId = routeId(req)
  if (!jobId) {
    sendError(res, 400, 'invalid_id', 'A job id is required.')
    return
  }

  const { data, error } = await updateJob(client, jobId, auth.collegeId, parsed.value)
  if (error) {
    if (error.code === '42501') {
      sendError(res, 403, 'forbidden', 'You cannot edit this job.')
      return
    }
    if (error.code === '23514') {
      sendError(res, 400, 'validation_error', 'One or more values are not allowed.')
      return
    }
    sendError(res, 500, 'job_update_failed', 'Could not save the job.')
    return
  }
  if (!data) {
    sendError(res, 404, 'job_not_found', 'Job not found for your college.')
    return
  }

  const updated = data as unknown as JobRow
  await recordAuditLog({
    actorId: auth.userId,
    actorRole: auth.role,
    action: 'job_updated',
    targetType: 'campus_job',
    targetId: updated.id,
    metadata: {
      collegeId: auth.collegeId,
      fields: Object.keys(parsed.value),
    },
    ipAddress: getClientIp(req),
  })

  res.status(200).json(mapJobRow(updated))
}

async function loadOwnedJob(req: Request, res: Response): Promise<JobRow | null> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return null
  }
  if (!auth.collegeId) {
    sendError(res, 403, 'no_college', 'No college is assigned to this account.')
    return null
  }

  const jobId = routeId(req)
  if (!jobId) {
    sendError(res, 400, 'invalid_id', 'A job id is required.')
    return null
  }

  const { data, error } = await getJob(client, jobId)
  if (error) {
    sendError(res, 500, 'job_read_failed', 'Could not load the job.')
    return null
  }
  if (!data) {
    sendError(res, 404, 'job_not_found', 'Job not found.')
    return null
  }

  const row = data as unknown as JobRow
  if (row.college_id !== auth.collegeId) {
    sendError(res, 404, 'job_not_found', 'Job not found for your college.')
    return null
  }

  return row
}

// POST /api/jobs/:id/publish — validate completeness and publish.
export async function publishJobHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const job = await loadOwnedJob(req, res)
  if (!job) return

  if (job.status !== 'published') {
    const fields = publishErrorsFromRow(job)
    if (Object.keys(fields).length > 0) {
      sendError(res, 400, 'job_incomplete', 'Complete the required fields before publishing.', {
        fields,
      })
      return
    }

    const { data, error } = await updateJob(client, job.id, auth.collegeId as string, {
      status: 'published',
    })
    if (error || !data) {
      sendError(res, 500, 'job_publish_failed', 'Could not publish the job.')
      return
    }

    const published = data as unknown as JobRow
    await recordAuditLog({
      actorId: auth.userId,
      actorRole: auth.role,
      action: 'job_published',
      targetType: 'campus_job',
      targetId: published.id,
      metadata: {
        collegeId: auth.collegeId,
        company: published.company,
        title: published.title,
      },
      ipAddress: getClientIp(req),
    })

    // One notification per student of the posting college — the job just became
    // visible to them, and this fires only on the draft -> published transition.
    if (auth.collegeId) {
      const { data: students } = await client
        .from('profiles')
        .select('id')
        .eq('college_id', auth.collegeId)
        .eq('role', 'student')
        .limit(2000)

      const ids = Array.isArray(students)
        ? students
            .map((row) => (row as { id?: unknown }).id)
            .filter((id): id is string => typeof id === 'string')
        : []

      await notifyMany(req, ids, {
        type: 'job_published',
        title: 'New campus drive published',
        body: `${published.company} — ${published.title} is now accepting applications.`,
        payload: { jobId: published.id, company: published.company, title: published.title },
        link: 'job-portal',
      })
    }

    res.status(200).json(mapJobRow(published))
    return
  }

  res.status(200).json(mapJobRow(job))
}

// POST /api/jobs/:id/close — stop accepting applications.
export async function closeJobHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const job = await loadOwnedJob(req, res)
  if (!job) return

  if (job.status === 'closed') {
    res.status(200).json(mapJobRow(job))
    return
  }

  const { data, error } = await updateJob(client, job.id, auth.collegeId as string, {
    status: 'closed',
  })
  if (error || !data) {
    sendError(res, 500, 'job_close_failed', 'Could not close the job.')
    return
  }

  const closed = data as unknown as JobRow
  await recordAuditLog({
    actorId: auth.userId,
    actorRole: auth.role,
    action: 'job_closed',
    targetType: 'campus_job',
    targetId: closed.id,
    metadata: {
      collegeId: auth.collegeId,
      company: closed.company,
      title: closed.title,
    },
    ipAddress: getClientIp(req),
  })

  res.status(200).json(mapJobRow(closed))
}

// Maps an eligibility verdict to the API's existing error vocabulary, so a
// student sees a specific, actionable message instead of a generic refusal.
function sendEligibilityError(
  res: Response,
  reason: EligibilityReason,
  message: string,
  auth: NonNullable<Request['auth']>,
): void {
  switch (reason) {
    case 'job_not_open':
      sendError(res, 409, 'job_not_open', message)
      return
    case 'application_closed':
      sendError(res, 409, 'application_closed', message)
      return
    case 'external_application_required':
      sendError(res, 422, 'external_application_required', message)
      return
    case 'not_your_college':
      sendError(res, 403, 'not_eligible_college', message)
      return
    case 'college_verification_required':
      sendError(res, 403, 'college_verification_required', message, {
        fields: { verificationStatus: auth.collegeVerificationStatus ?? 'pending' },
      })
      return
    case 'branch_not_eligible':
      sendError(res, 403, 'not_eligible_branch', message)
      return
    case 'cgpa_missing':
      sendError(res, 422, 'eligibility_cgpa_missing', message, { fields: { cgpa: message } })
      return
    case 'cgpa_below_minimum':
      sendError(res, 403, 'not_eligible_cgpa', message, { fields: { cgpa: message } })
      return
    case 'backlogs_missing':
      sendError(res, 422, 'eligibility_backlogs_missing', message, {
        fields: { activeBacklogs: message },
      })
      return
    case 'too_many_backlogs':
      sendError(res, 403, 'not_eligible_backlogs', message, {
        fields: { activeBacklogs: message },
      })
      return
    default:
      sendError(res, eligibilityHttpStatus(reason), 'not_eligible', message)
  }
}

// GET /api/jobs/:id/eligibility — read-only preview of the server's verdict.
// The apply endpoint re-runs the same rules, so this is a convenience for the
// UI and never an authorization decision by itself.
export async function getJobEligibilityHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }
  if (auth.role !== 'student') {
    sendError(res, 403, 'forbidden', 'Eligibility is only available to students.')
    return
  }

  const jobId = routeId(req)
  if (!jobId) {
    sendError(res, 400, 'invalid_id', 'A job id is required.')
    return
  }

  const { data: jobData, error: jobError } = await getJob(client, jobId)
  if (jobError) {
    sendError(res, 500, 'job_read_failed', 'Could not load the job.')
    return
  }
  if (!jobData) {
    sendError(res, 404, 'job_not_found', 'Job not found.')
    return
  }

  const { data: profileData, error: profileError } = await getOwnProfile(client, auth.userId)
  if (profileError) {
    sendError(res, 500, 'profile_read_failed', 'Could not load your profile.')
    return
  }

  const job = jobData as unknown as JobRow
  const profile = (profileData ?? null) as unknown as {
    branch: string | null
    cgpa: number | string | null
    active_backlogs: number | string | null
  } | null

  const verdict = evaluateJobEligibility({
    job: {
      status: job.status,
      job_type: job.job_type,
      college_id: job.college_id,
      application_deadline: job.application_deadline,
      application_link: job.application_link,
      branches: job.branches,
      min_cgpa: job.min_cgpa,
      allowed_backlogs: job.allowed_backlogs,
    },
    student: {
      collegeId: auth.collegeId,
      collegeVerificationStatus: auth.collegeVerificationStatus ?? null,
      branch: profile?.branch ?? null,
      cgpa: profile?.cgpa ?? null,
      activeBacklogs: profile?.active_backlogs ?? null,
    },
    today: todayISO(),
  })

  res.status(200).json(verdict)
}

// POST /api/jobs/:id/applications — a student applies to an internal job.
export async function applyToJobHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }
  if (auth.role !== 'student') {
    sendError(res, 403, 'forbidden', 'Only students can apply to jobs.')
    return
  }

  const jobId = routeId(req)
  if (!jobId) {
    sendError(res, 400, 'invalid_id', 'A job id is required.')
    return
  }

  const { data: jobData, error: jobError } = await getJob(client, jobId)
  if (jobError) {
    sendError(res, 500, 'job_read_failed', 'Could not load the job.')
    return
  }
  if (!jobData) {
    sendError(res, 404, 'job_not_found', 'Job not found.')
    return
  }

  const job = jobData as unknown as JobRow

  const { data: profileData, error: profileError } = await getOwnProfile(client, auth.userId)
  if (profileError) {
    sendError(res, 500, 'profile_read_failed', 'Could not load your profile.')
    return
  }
  if (!profileData) {
    sendError(res, 409, 'profile_incomplete', 'Complete your profile before applying.')
    return
  }

  const writer = getServiceWriteClient(req)
  if (!writer) {
    sendError(res, 503, 'write_unavailable', 'Application storage is not configured.')
    return
  }

  const profile = profileData as unknown as {
    full_name: string | null
    branch: string | null
    cgpa: number | string | null
    active_backlogs: number | string | null
  }

  // Server-authoritative eligibility. The same rules back the preview endpoint,
  // and the database trigger repeats them, so a client cannot decide for itself.
  const verdict = evaluateJobEligibility({
    job: {
      status: job.status,
      job_type: job.job_type,
      college_id: job.college_id,
      application_deadline: job.application_deadline,
      application_link: job.application_link,
      branches: job.branches,
      min_cgpa: job.min_cgpa,
      allowed_backlogs: job.allowed_backlogs,
    },
    student: {
      collegeId: auth.collegeId,
      collegeVerificationStatus: auth.collegeVerificationStatus ?? null,
      branch: profile.branch,
      cgpa: profile.cgpa,
      activeBacklogs: profile.active_backlogs,
    },
    today: todayISO(),
  })

  if (!verdict.eligible) {
    sendEligibilityError(res, verdict.reason, verdict.message, auth)
    return
  }

  const { data: existing, error: existingError } = await findApplication(
    client,
    job.id,
    auth.userId,
  )
  if (existingError) {
    sendError(res, 500, 'application_read_failed', 'Could not check your applications.')
    return
  }
  if (existing) {
    sendError(res, 409, 'already_applied', 'You have already applied to this job.')
    return
  }

  const { data, error } = await createApplication(writer, {
    job_id: job.id,
    student_id: auth.userId,
    student_name: profile.full_name ?? null,
    status: 'Applied',
  })

  if (error) {
    if (isUniqueViolation(error)) {
      sendError(res, 409, 'already_applied', 'You have already applied to this job.')
      return
    }
    if (error.code === '42501') {
      sendError(res, 403, 'not_eligible', 'You are not eligible to apply to this job.')
      return
    }
    sendError(res, 500, 'application_create_failed', 'Could not submit your application.')
    return
  }

  res.status(201).json(mapApplicationRow(data as unknown as ApplicationRow))

  // Confirm the submission to the student. One notification per successful
  // apply — duplicate applies return 409 above and never reach this line.
  await notify(req, {
    userId: auth.userId,
    type: 'application_submitted',
    title: 'Application submitted',
    body: `Your application to ${job.company} — ${job.title} was submitted.`,
    payload: { jobId: job.id, company: job.company, title: job.title },
    link: 'job-portal',
  })
}

// GET /api/jobs/:id/applications — officers list applicants for their own job.
export async function listJobApplicationsHandler(req: Request, res: Response): Promise<void> {
  const job = await loadOwnedJob(req, res)
  if (!job) return

  const client = req.supabase
  if (!client) return

  const { data, error } = await listApplicationsForJob(client, job.id, parsePage(req))
  if (error) {
    sendError(res, 500, 'applications_read_failed', 'Could not load applicants.')
    return
  }

  const rows = (data ?? []) as unknown as ApplicationRow[]
  res.status(200).json(rows.map(mapApplicationRow))
}
