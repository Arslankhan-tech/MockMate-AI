import type { Request, Response } from 'express'
import { getSupabaseAdminClient } from '../services/supabase.js'
import { recordAuditLog, fetchAuditLogs } from '../services/audit.service.js'
import { sendDbError, sendError } from '../utils/http.js'
import { JOB_COLUMNS, APPLICATION_COLUMNS, type JobRow, type ApplicationRow } from '../services/jobs.service.js'

function getAdminClient(res: Response, req?: Request) {
  if (req?.supabaseWrite !== undefined) {
    return req.supabaseWrite
  }
  const client = getSupabaseAdminClient()
  if (!client) {
    sendError(res, 503, 'service_unavailable', 'Database admin service is not configured')
    return null
  }
  return client
}

function getClientIp(req: Request): string | null {
  const forwarded = req.headers?.['x-forwarded-for']
  if (typeof forwarded === 'string') {
    return forwarded.split(',')[0].trim()
  }
  return req.socket?.remoteAddress ?? null
}

function getParam(req: Request, name: string): string {
  const val = req.params[name]
  if (typeof val === 'string') return val
  if (Array.isArray(val) && typeof val[0] === 'string') return val[0]
  return ''
}

// Bounded pagination for admin lists. Keeps the response a plain array so the
// frontend contract is unchanged, while preventing one request from pulling an
// entire table.
const DEFAULT_ADMIN_PAGE = 500
const MAX_ADMIN_PAGE = 1000

function parseAdminPage(req: Request): { limit: number; offset: number } {
  const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : NaN
  const rawOffset = typeof req.query.offset === 'string' ? Number(req.query.offset) : NaN
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_ADMIN_PAGE)
    : DEFAULT_ADMIN_PAGE
  const offset = Number.isFinite(rawOffset) ? Math.max(Math.trunc(rawOffset), 0) : 0
  return { limit, offset }
}

// ============================================================================
// 1. DASHBOARD & ANALYTICS
// ============================================================================

export async function getAdminDashboardHandler(_req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  try {
    const [
      studentsRes,
      collegesRes,
      officersRes,
      pendingOfficersRes,
      approvedOfficersRes,
      suspendedOfficersRes,
      rejectedOfficersRes,
      totalDrivesRes,
      activeDrivesRes,
      totalApplicationsRes,
      applicationsStatusRes,
      recentActivityRes,
      interviewsRes,
      interviewTurnsRes,
      evaluationsRes,
      practiceQuestionsRes,
      activePracticeQuestionsRes,
      branchMcqQuestionsRes,
      aptitudeQuestionsRes,
    ] = await Promise.all([
      client.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'student'),
      client.from('colleges').select('id', { count: 'exact', head: true }),
      client.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'placement-officer'),
      client.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'placement-officer').eq('approval_status', 'pending'),
      client.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'placement-officer').eq('approval_status', 'approved'),
      client.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'placement-officer').eq('approval_status', 'suspended'),
      client.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'placement-officer').eq('approval_status', 'rejected'),
      client.from('campus_jobs').select('id', { count: 'exact', head: true }),
      client.from('campus_jobs').select('id', { count: 'exact', head: true }).eq('status', 'published'),
      client.from('job_applications').select('id', { count: 'exact', head: true }),
      client.from('job_applications').select('status'),
      fetchAuditLogs({ limit: 10 }),
      client.from('interview_sessions').select('id', { count: 'exact', head: true }),
      client.from('interview_turns').select('id', { count: 'exact', head: true }),
      client.from('interview_turn_evaluations').select('id', { count: 'exact', head: true }),
      client.from('practice_questions').select('id', { count: 'exact', head: true }),
      client.from('practice_questions').select('id', { count: 'exact', head: true }).eq('is_active', true),
      client.from('practice_questions').select('id', { count: 'exact', head: true }).eq('kind', 'branch_mcq'),
      client.from('practice_questions').select('id', { count: 'exact', head: true }).eq('kind', 'aptitude'),
    ])

    // Calculate application status breakdown
    const appStatusCounts: Record<string, number> = {
      Applied: 0,
      'Under Review': 0,
      Shortlisted: 0,
      Rejected: 0,
    }
    if (applicationsStatusRes.data) {
      for (const app of applicationsStatusRes.data) {
        if (app.status && typeof appStatusCounts[app.status] === 'number') {
          appStatusCounts[app.status]++
        }
      }
    }

    res.status(200).json({
      metrics: {
        totalStudents: studentsRes.count ?? 0,
        totalColleges: collegesRes.count ?? 0,
        totalOfficers: officersRes.count ?? 0,
        pendingOfficers: pendingOfficersRes.count ?? 0,
        approvedOfficers: approvedOfficersRes.count ?? 0,
        suspendedOfficers: suspendedOfficersRes.count ?? 0,
        rejectedOfficers: rejectedOfficersRes.count ?? 0,
        totalDrives: totalDrivesRes.count ?? 0,
        activeDrives: activeDrivesRes.count ?? 0,
        totalApplications: totalApplicationsRes.count ?? 0,
        totalInterviews: interviewsRes.count ?? 0,
        totalInterviewTurns: interviewTurnsRes.count ?? 0,
        totalEvaluations: evaluationsRes.count ?? 0,
        totalPracticeQuestions: practiceQuestionsRes.count ?? 0,
        activePracticeQuestions: activePracticeQuestionsRes.count ?? 0,
        branchMcqPracticeQuestions: branchMcqQuestionsRes.count ?? 0,
        aptitudePracticeQuestions: aptitudeQuestionsRes.count ?? 0,
      },
      applicationsByStatus: appStatusCounts,
      recentActivity: recentActivityRes.logs,
    })
  } catch (err) {
    console.error('[admin.dashboard] Failed to build dashboard metrics:', err)
    sendError(res, 500, 'dashboard_failed', 'Failed to retrieve admin dashboard metrics')
  }
}

// ============================================================================
// 2. COLLEGE MANAGEMENT
// ============================================================================

export async function listAdminCollegesHandler(_req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  try {
    const { data: colleges, error } = await client
      .from('colleges')
      .select('id, name, slug, status, created_at')
      .order('name', { ascending: true })

    if (error) {
      sendDbError(res, 500, 'colleges_fetch_failed', 'Could not load colleges.', error)
      return
    }

    // Load student and officer counts per college
    const { data: profiles } = await client
      .from('profiles')
      .select('college_id, role, approval_status')
      .not('college_id', 'is', null)

    const counts: Record<string, { students: number; officers: number; pendingOfficers: number }> = {}
    for (const p of profiles ?? []) {
      if (!p.college_id) continue
      if (!counts[p.college_id]) {
        counts[p.college_id] = { students: 0, officers: 0, pendingOfficers: 0 }
      }
      if (p.role === 'student') {
        counts[p.college_id].students++
      } else if (p.role === 'placement-officer') {
        if (p.approval_status === 'pending') {
          counts[p.college_id].pendingOfficers++
        } else if (p.approval_status === 'approved') {
          counts[p.college_id].officers++
        }
      }
    }

    const result = (colleges ?? []).map(c => ({
      ...c,
      status: c.status ?? 'active',
      studentCount: counts[c.id]?.students ?? 0,
      officerCount: counts[c.id]?.officers ?? 0,
      pendingOfficerCount: counts[c.id]?.pendingOfficers ?? 0,
    }))

    res.status(200).json(result)
  } catch (err) {
    console.error('[admin.colleges] Failed to list colleges:', err)
    sendError(res, 500, 'colleges_error', 'Failed to load colleges')
  }
}

export async function createCollegeHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const { name, slug } = req.body ?? {}
  if (typeof name !== 'string' || !name.trim()) {
    sendError(res, 400, 'invalid_name', 'College name is required')
    return
  }

  const normalizedName = name.trim()
  const normalizedSlug = (typeof slug === 'string' && slug.trim()
    ? slug.trim()
    : normalizedName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
  )

  const { data, error } = await client
    .from('colleges')
    .insert({
      name: normalizedName,
      slug: normalizedSlug,
      status: 'active',
    })
    .select('id, name, slug, status, created_at')
    .single()

  if (error) {
    if (error.code === '23505') {
      sendError(res, 409, 'slug_conflict', 'A college with this identifier already exists')
      return
    }
    sendDbError(res, 500, 'create_failed', 'Could not create the record.', error)
    return
  }

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'college_created',
    targetType: 'college',
    targetId: data.id,
    metadata: { name: data.name, slug: data.slug },
    ipAddress: getClientIp(req),
  })

  res.status(201).json(data)
}

export async function updateCollegeHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const collegeId = getParam(req, 'id')
  if (!collegeId) {
    sendError(res, 400, 'invalid_id', 'College ID is required')
    return
  }

  const { name, status } = req.body ?? {}
  const patch: Record<string, unknown> = {}

  if (typeof name === 'string' && name.trim()) {
    patch.name = name.trim()
  }
  if (status === 'active' || status === 'inactive') {
    patch.status = status
  }

  if (Object.keys(patch).length === 0) {
    sendError(res, 400, 'empty_patch', 'No valid updates provided')
    return
  }

  const { data, error } = await client
    .from('colleges')
    .update(patch)
    .eq('id', collegeId)
    .select('id, name, slug, status, created_at')
    .maybeSingle()

  if (error) {
    sendDbError(res, 500, 'update_failed', 'Could not save the changes.', error)
    return
  }
  if (!data) {
    sendError(res, 404, 'not_found', 'College not found')
    return
  }

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'college_updated',
    targetType: 'college',
    targetId: collegeId,
    metadata: patch,
    ipAddress: getClientIp(req),
  })

  res.status(200).json(data)
}

// ============================================================================
// 3. PLACEMENT OFFICER MANAGEMENT
// ============================================================================

export async function listOfficersHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  try {
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : null
    const rawSearch = typeof req.query.search === 'string' ? req.query.search.trim() : ''
    const searchFilter = rawSearch.replace(/[(),*"\\]/g, ' ').trim()
    const { limit, offset } = parseAdminPage(req)

    let query = client
      .from('profiles')
      .select('id, email, full_name, phone, role, approval_status, rejection_reason, college_id, designation, department, created_at, updated_at')
      .eq('role', 'placement-officer')
      .order('created_at', { ascending: false })

    if (statusFilter && ['pending', 'approved', 'rejected', 'suspended'].includes(statusFilter)) {
      query = query.eq('approval_status', statusFilter)
    }

    if (searchFilter) {
      const pattern = `%${searchFilter}%`
      query = query.or(
        [
          `full_name.ilike.${pattern}`,
          `email.ilike.${pattern}`,
        ].join(','),
      )
    }

    const { data: officers, error } = await query.range(offset, offset + limit - 1)
    if (error) {
      sendDbError(res, 500, 'officers_fetch_failed', 'Could not load placement officers.', error)
      return
    }

    // Attach college names
    const { data: colleges } = await client.from('colleges').select('id, name')
    const collegeMap = new Map((colleges ?? []).map(c => [c.id, c.name]))

    const result = (officers ?? []).map(o => ({
      ...o,
      approval_status: o.approval_status ?? 'approved',
      collegeName: o.college_id ? collegeMap.get(o.college_id) ?? 'Unknown College' : 'Unassigned',
    }))

    res.status(200).json(result)
  } catch (err) {
    console.error('[admin.officers] Failed to list officers:', err)
    sendError(res, 500, 'officers_error', 'Failed to retrieve officers')
  }
}

export async function approveOfficerHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const officerId = getParam(req, 'id')
  if (!officerId) {
    sendError(res, 400, 'invalid_id', 'Officer ID is required')
    return
  }

  const { collegeId } = req.body ?? {}
  const patch: Record<string, unknown> = {
    approval_status: 'approved',
    rejection_reason: null,
  }

  if (typeof collegeId === 'string' && collegeId.trim()) {
    patch.college_id = collegeId.trim()
  }

  const { data: currentOfficer } = await client
    .from('profiles')
    .select('id, email, full_name, college_id')
    .eq('id', officerId)
    .eq('role', 'placement-officer')
    .maybeSingle()

  if (!currentOfficer) {
    sendError(res, 404, 'not_found', 'Placement officer not found')
    return
  }

  const { data, error } = await client
    .from('profiles')
    .update(patch)
    .eq('id', officerId)
    .eq('role', 'placement-officer')
    .select('id, email, full_name, approval_status, college_id')
    .maybeSingle()

  if (error) {
    sendDbError(res, 500, 'approval_failed', 'Could not approve the officer.', error)
    return
  }
  if (!data) {
    sendError(res, 404, 'not_found', 'Placement officer not found')
    return
  }

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'officer_approved',
    targetType: 'officer',
    targetId: officerId,
    metadata: {
      officerEmail: currentOfficer.email,
      officerName: currentOfficer.full_name,
      assignedCollegeId: data.college_id,
    },
    ipAddress: getClientIp(req),
  })

  res.status(200).json(data)
}

export async function rejectOfficerHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const officerId = getParam(req, 'id')
  if (!officerId) {
    sendError(res, 400, 'invalid_id', 'Officer ID is required')
    return
  }

  const { reason } = req.body ?? {}
  const rejectionReason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Application rejected by Super Admin'

  const { data: currentOfficer } = await client
    .from('profiles')
    .select('id, email, full_name')
    .eq('id', officerId)
    .eq('role', 'placement-officer')
    .maybeSingle()

  if (!currentOfficer) {
    sendError(res, 404, 'not_found', 'Placement officer not found')
    return
  }

  const { data, error } = await client
    .from('profiles')
    .update({
      approval_status: 'rejected',
      rejection_reason: rejectionReason,
    })
    .eq('id', officerId)
    .eq('role', 'placement-officer')
    .select('id, email, full_name, approval_status, rejection_reason')
    .maybeSingle()

  if (error) {
    sendDbError(res, 500, 'rejection_failed', 'Could not record the rejection.', error)
    return
  }
  if (!data) {
    sendError(res, 404, 'not_found', 'Placement officer not found')
    return
  }

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'officer_rejected',
    targetType: 'officer',
    targetId: officerId,
    metadata: {
      officerEmail: currentOfficer.email,
      officerName: currentOfficer.full_name,
      reason: rejectionReason,
    },
    ipAddress: getClientIp(req),
  })

  res.status(200).json(data)
}

export async function suspendOfficerHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const officerId = getParam(req, 'id')
  if (!officerId) {
    sendError(res, 400, 'invalid_id', 'Officer ID is required')
    return
  }

  const { reason } = req.body ?? {}
  const suspensionReason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Account suspended by administrator'

  const { data, error } = await client
    .from('profiles')
    .update({
      approval_status: 'suspended',
      rejection_reason: suspensionReason,
    })
    .eq('id', officerId)
    .eq('role', 'placement-officer')
    .select('id, email, full_name, approval_status, rejection_reason')
    .maybeSingle()

  if (error) {
    sendDbError(res, 500, 'suspension_failed', 'Could not suspend the account.', error)
    return
  }
  if (!data) {
    sendError(res, 404, 'not_found', 'Placement officer not found')
    return
  }

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'officer_suspended',
    targetType: 'officer',
    targetId: officerId,
    metadata: { reason: suspensionReason },
    ipAddress: getClientIp(req),
  })

  res.status(200).json(data)
}

export async function reactivateOfficerHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const officerId = getParam(req, 'id')
  if (!officerId) {
    sendError(res, 400, 'invalid_id', 'Officer ID is required')
    return
  }

  const { data, error } = await client
    .from('profiles')
    .update({
      approval_status: 'approved',
      rejection_reason: null,
    })
    .eq('id', officerId)
    .eq('role', 'placement-officer')
    .select('id, email, full_name, approval_status')
    .maybeSingle()

  if (error) {
    sendDbError(res, 500, 'reactivation_failed', 'Could not reactivate the account.', error)
    return
  }
  if (!data) {
    sendError(res, 404, 'not_found', 'Placement officer not found')
    return
  }

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'officer_reactivated',
    targetType: 'officer',
    targetId: officerId,
    metadata: {},
    ipAddress: getClientIp(req),
  })

  res.status(200).json(data)
}

export async function assignOfficerCollegeHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const officerId = getParam(req, 'id')
  const { collegeId } = req.body ?? {}
  if (!officerId || typeof collegeId !== 'string' || !collegeId.trim()) {
    sendError(res, 400, 'invalid_input', 'Officer ID and valid College ID are required')
    return
  }

  // Verify college exists
  const { data: college } = await client
    .from('colleges')
    .select('id, name')
    .eq('id', collegeId.trim())
    .maybeSingle()

  if (!college) {
    sendError(res, 404, 'college_not_found', 'Selected college does not exist')
    return
  }

  const { data, error } = await client
    .from('profiles')
    .update({ college_id: collegeId.trim() })
    .eq('id', officerId)
    .eq('role', 'placement-officer')
    .select('id, email, full_name, college_id')
    .maybeSingle()

  if (error) {
    sendDbError(res, 500, 'assignment_failed', 'Could not update the assignment.', error)
    return
  }
  if (!data) {
    sendError(res, 404, 'not_found', 'Placement officer not found')
    return
  }

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'officer_college_reassigned',
    targetType: 'officer',
    targetId: officerId,
    metadata: { newCollegeId: collegeId, collegeName: college.name },
    ipAddress: getClientIp(req),
  })

  res.status(200).json({ ...data, collegeName: college.name })
}

// ============================================================================
// 4. STUDENT MANAGEMENT
// ============================================================================

export async function listStudentsHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  try {
    const collegeId = typeof req.query.collegeId === 'string' ? req.query.collegeId : null
    const branch = typeof req.query.branch === 'string' ? req.query.branch : null
    const verificationStatus = typeof req.query.verificationStatus === 'string' ? req.query.verificationStatus : null
    const rawSearch = typeof req.query.search === 'string' ? req.query.search.trim() : ''
    const search = rawSearch.replace(/[(),*"\\]/g, ' ').trim()
    const { limit, offset } = parseAdminPage(req)

    let query = client
      .from('profiles')
      .select('id, email, full_name, phone, branch, grad_year, college_id, roll_number, college_verification_status, college_verification_reason, verified_by, verified_at, created_at, updated_at')
      .eq('role', 'student')
      .order('created_at', { ascending: false })

    if (collegeId) {
      query = query.eq('college_id', collegeId)
    }
    if (branch) {
      query = query.eq('branch', branch)
    }
    if (verificationStatus && ['pending', 'verified', 'rejected'].includes(verificationStatus)) {
      query = query.eq('college_verification_status', verificationStatus)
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
      sendDbError(res, 500, 'students_fetch_failed', 'Could not load students.', error)
      return
    }

    const { data: colleges } = await client.from('colleges').select('id, name')
    const collegeMap = new Map((colleges ?? []).map(c => [c.id, c.name]))

    // Application counts per student
    const { data: applications } = await client.from('job_applications').select('student_id, status')
    const appCountMap = new Map<string, number>()
    for (const app of applications ?? []) {
      appCountMap.set(app.student_id, (appCountMap.get(app.student_id) ?? 0) + 1)
    }

    const result = (students ?? []).map(s => ({
      ...s,
      collegeName: s.college_id ? collegeMap.get(s.college_id) ?? 'Unknown College' : 'Unassigned',
      applicationCount: appCountMap.get(s.id) ?? 0,
    }))

    res.status(200).json(result)
  } catch (err) {
    console.error('[admin.students] Failed to list students:', err)
    sendError(res, 500, 'students_error', 'Failed to retrieve students')
  }
}

export async function getStudentDetailsHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const studentId = getParam(req, 'id')
  if (!studentId) {
    sendError(res, 400, 'invalid_id', 'Student ID is required')
    return
  }

  try {
    const { data: profile, error } = await client
      .from('profiles')
      .select('id, email, full_name, phone, branch, grad_year, college_id, roll_number, college_verification_status, college_verification_reason, verified_by, verified_at, created_at, updated_at')
      .eq('id', studentId)
      .eq('role', 'student')
      .maybeSingle()

    if (error) {
      sendDbError(res, 500, 'student_fetch_failed', 'Could not load the student.', error)
      return
    }
    if (!profile) {
      sendError(res, 404, 'not_found', 'Student profile not found')
      return
    }

    let collegeName = 'Unassigned'
    if (profile.college_id) {
      const { data: college } = await client
        .from('colleges')
        .select('name')
        .eq('id', profile.college_id)
        .maybeSingle()
      if (college) collegeName = college.name
    }

    // Load student's applications
    const { data: applications } = await client
      .from('job_applications')
      .select('id, job_id, status, applied_at, campus_jobs(company, title, job_type, package)')
      .eq('student_id', studentId)
      .order('applied_at', { ascending: false })

    // Load interview stats
    const { data: interviews } = await client
      .from('interview_sessions')
      .select('id, interview_type, overall_score, status, created_at')
      .eq('student_id', studentId)
      .order('created_at', { ascending: false })

    res.status(200).json({
      profile: {
        ...profile,
        collegeName,
      },
      applications: applications ?? [],
      interviews: interviews ?? [],
    })
  } catch (err) {
    console.error('[admin.students] Failed to get student details:', err)
    sendError(res, 500, 'student_details_error', 'Failed to retrieve student details')
  }
}

export async function updateStudentCollegeHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const studentId = getParam(req, 'id')
  const { collegeId } = req.body ?? {}

  const targetCollegeId = typeof collegeId === 'string' && collegeId.trim() ? collegeId.trim() : null

  if (targetCollegeId) {
    const { data: col } = await client.from('colleges').select('id, name').eq('id', targetCollegeId).maybeSingle()
    if (!col) {
      sendError(res, 404, 'college_not_found', 'Selected college does not exist')
      return
    }
  }

  const { data, error } = await client
    .from('profiles')
    .update({ college_id: targetCollegeId })
    .eq('id', studentId)
    .eq('role', 'student')
    .select('id, email, full_name, college_id')
    .maybeSingle()

  if (error) {
    sendDbError(res, 500, 'update_failed', 'Could not save the changes.', error)
    return
  }
  if (!data) {
    sendError(res, 404, 'not_found', 'Student not found')
    return
  }

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'student_college_assigned',
    targetType: 'student',
    targetId: studentId,
    metadata: { collegeId: targetCollegeId },
    ipAddress: getClientIp(req),
  })

  res.status(200).json(data)
}

export async function verifyAdminStudentHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res, req)
  if (!client) return

  const studentId = getParam(req, 'id')
  if (!studentId) {
    sendError(res, 400, 'invalid_id', 'Student ID is required')
    return
  }

  try {
    const { data: student, error: fetchErr } = await client
      .from('profiles')
      .select('id, email, full_name, college_id, roll_number, college_verification_status')
      .eq('id', studentId)
      .eq('role', 'student')
      .maybeSingle()

    if (fetchErr || !student) {
      sendError(res, 404, 'not_found', 'Student profile not found')
      return
    }

    // If student has college and roll number, verify uniqueness
    if (student.college_id && student.roll_number && student.roll_number.trim()) {
      const cleanRoll = student.roll_number.trim().toLowerCase()
      const { data: duplicates } = await client
        .from('profiles')
        .select('id, roll_number')
        .eq('college_id', student.college_id)
        .eq('role', 'student')
        .eq('college_verification_status', 'verified')
        .neq('id', studentId)

      const hasDuplicate = (duplicates ?? []).some(
        s => s.roll_number && s.roll_number.trim().toLowerCase() === cleanRoll
      )

      if (hasDuplicate) {
        sendError(
          res,
          409,
          'duplicate_roll_number',
          `Roll number '${student.roll_number}' is already verified for another student in this college.`
        )
        return
      }
    }

    const now = new Date().toISOString()
    const { data: updated, error: updateErr } = await client
      .from('profiles')
      .update({
        college_verification_status: 'verified',
        college_verification_reason: null,
        verified_by: req.auth!.userId,
        verified_at: now,
      })
      .eq('id', studentId)
      .select('id, email, full_name, college_id, roll_number, college_verification_status, college_verification_reason, verified_by, verified_at')
      .maybeSingle()

    if (updateErr || !updated) {
      sendError(res, 500, 'update_failed', updateErr?.message ?? 'Could not verify student')
      return
    }

    await recordAuditLog({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'student_college_verified',
      targetType: 'student',
      targetId: studentId,
      metadata: { collegeId: student.college_id, rollNumber: student.roll_number },
      ipAddress: getClientIp(req),
    })

    res.status(200).json(updated)
  } catch (err) {
    console.error('[admin.students] Failed to verify student:', err)
    sendError(res, 500, 'verification_error', 'Failed to verify student')
  }
}

export async function rejectAdminStudentHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res, req)
  if (!client) return

  const studentId = getParam(req, 'id')
  if (!studentId) {
    sendError(res, 400, 'invalid_id', 'Student ID is required')
    return
  }

  const { reason } = req.body ?? {}
  const rejectionReason = typeof reason === 'string' && reason.trim()
    ? reason.trim()
    : 'Enrollment verification rejected by administrator.'

  try {
    const now = new Date().toISOString()
    const { data: updated, error: updateErr } = await client
      .from('profiles')
      .update({
        college_verification_status: 'rejected',
        college_verification_reason: rejectionReason,
        verified_by: req.auth!.userId,
        verified_at: now,
      })
      .eq('id', studentId)
      .eq('role', 'student')
      .select('id, email, full_name, college_id, roll_number, college_verification_status, college_verification_reason, verified_by, verified_at')
      .maybeSingle()

    if (updateErr || !updated) {
      sendDbError(res, 500, 'update_failed', 'Could not reject the student verification.', updateErr)
      return
    }

    await recordAuditLog({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'student_college_rejected',
      targetType: 'student',
      targetId: studentId,
      metadata: { reason: rejectionReason },
      ipAddress: getClientIp(req),
    })

    res.status(200).json(updated)
  } catch (err) {
    console.error('[admin.students] Failed to reject student verification:', err)
    sendError(res, 500, 'rejection_error', 'Failed to reject student verification')
  }
}

// ============================================================================
// 5. PLACEMENT DRIVE MANAGEMENT
// ============================================================================

export async function listAllDrivesHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  try {
    const collegeId = typeof req.query.collegeId === 'string' ? req.query.collegeId : null
    const status = typeof req.query.status === 'string' ? req.query.status : null
    const { limit, offset } = parseAdminPage(req)

    let query = client
      .from('campus_jobs')
      .select(JOB_COLUMNS)
      .order('created_at', { ascending: false })

    if (collegeId) {
      query = query.eq('college_id', collegeId)
    }
    if (status && ['draft', 'published', 'closed'].includes(status)) {
      query = query.eq('status', status)
    }

    const { data: rawDrives, error } = await query.range(offset, offset + limit - 1)
    if (error) {
      sendDbError(res, 500, 'drives_fetch_failed', 'Could not load placement drives.', error)
      return
    }

    const drives = (rawDrives ?? []) as unknown as JobRow[]

    const { data: colleges } = await client.from('colleges').select('id, name')
    const collegeMap = new Map((colleges ?? []).map(c => [c.id, c.name]))

    // Count applications for each drive
    const { data: apps } = await client.from('job_applications').select('job_id')
    const appCounts = new Map<string, number>()
    for (const a of apps ?? []) {
      appCounts.set(a.job_id, (appCounts.get(a.job_id) ?? 0) + 1)
    }

    const result = drives.map(d => ({
      ...d,
      collegeName: collegeMap.get(d.college_id) ?? 'Unknown College',
      applicationCount: appCounts.get(d.id) ?? 0,
    }))

    res.status(200).json(result)
  } catch (err) {
    console.error('[admin.drives] Failed to list drives:', err)
    sendError(res, 500, 'drives_error', 'Failed to retrieve placement drives')
  }
}

export async function createAdminDriveHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const {
    collegeId,
    company,
    title,
    description,
    jobType,
    eligibility,
    branches,
    minCgpa,
    allowedBacklogs,
    package: pkg,
    location,
    applicationDeadline,
    driveDate,
    status,
    applicationLink,
    linkLabel,
  } = req.body ?? {}

  if (!collegeId || !company || !title) {
    sendError(res, 400, 'invalid_input', 'College ID, company, and title are required')
    return
  }

  // Verify the target college exists before attaching a drive to it.
  const { data: college } = await client
    .from('colleges')
    .select('id')
    .eq('id', String(collegeId).trim())
    .maybeSingle()
  if (!college) {
    sendError(res, 404, 'college_not_found', 'Selected college does not exist')
    return
  }

  const { data: rawData, error } = await client
    .from('campus_jobs')
    .insert({
      college_id: collegeId,
      posted_by: req.auth!.userId,
      company: String(company).trim(),
      title: String(title).trim(),
      description: typeof description === 'string' ? description.trim() : '',
      job_type: jobType === 'Off-Campus' ? 'Off-Campus' : 'In-Campus',
      eligibility: typeof eligibility === 'string' ? eligibility.trim() : '',
      branches: Array.isArray(branches) ? branches : [],
      min_cgpa: Number(minCgpa ?? 0),
      allowed_backlogs: Number(allowedBacklogs ?? 0),
      package: typeof pkg === 'string' ? pkg.trim() : '',
      location: typeof location === 'string' ? location.trim() : '',
      application_deadline: applicationDeadline || null,
      drive_date: driveDate || null,
      status: status === 'published' ? 'published' : 'draft',
      application_link: applicationLink || null,
      link_label: linkLabel || null,
    })
    .select(JOB_COLUMNS)
    .single()

  if (error) {
    sendDbError(res, 500, 'drive_create_failed', 'Could not create the placement drive.', error)
    return
  }

  const data = rawData as unknown as JobRow

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'drive_created_by_admin',
    targetType: 'placement_drive',
    targetId: data.id,
    metadata: { company: data.company, title: data.title, collegeId },
    ipAddress: getClientIp(req),
  })

  res.status(201).json(data)
}

export async function updateAdminDriveHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const driveId = getParam(req, 'id')
  if (!driveId) {
    sendError(res, 400, 'invalid_id', 'Drive ID is required')
    return
  }

  const {
    collegeId,
    company,
    title,
    description,
    jobType,
    eligibility,
    branches,
    minCgpa,
    allowedBacklogs,
    package: pkg,
    location,
    applicationDeadline,
    driveDate,
    status,
    applicationLink,
    linkLabel,
  } = req.body ?? {}

  const patch: Record<string, unknown> = {}
  if (typeof collegeId === 'string' && collegeId.trim()) {
    const { data: college } = await client
      .from('colleges')
      .select('id')
      .eq('id', collegeId.trim())
      .maybeSingle()
    if (!college) {
      sendError(res, 404, 'college_not_found', 'Selected college does not exist')
      return
    }
    patch.college_id = collegeId.trim()
  }
  if (typeof company === 'string' && company.trim()) patch.company = company.trim()
  if (typeof title === 'string' && title.trim()) patch.title = title.trim()
  if (typeof description === 'string') patch.description = description.trim()
  if (jobType === 'In-Campus' || jobType === 'Off-Campus') patch.job_type = jobType
  if (typeof eligibility === 'string') patch.eligibility = eligibility.trim()
  if (Array.isArray(branches)) patch.branches = branches
  if (minCgpa !== undefined) patch.min_cgpa = Number(minCgpa)
  if (allowedBacklogs !== undefined) patch.allowed_backlogs = Number(allowedBacklogs)
  if (typeof pkg === 'string') patch.package = pkg.trim()
  if (typeof location === 'string') patch.location = location.trim()
  if (applicationDeadline !== undefined) patch.application_deadline = applicationDeadline || null
  if (driveDate !== undefined) patch.drive_date = driveDate || null
  if (['draft', 'published', 'closed'].includes(status)) patch.status = status
  if (applicationLink !== undefined) patch.application_link = applicationLink || null
  if (linkLabel !== undefined) patch.link_label = linkLabel || null

  if (Object.keys(patch).length === 0) {
    sendError(res, 400, 'empty_patch', 'No valid drive updates provided')
    return
  }

  const { data: rawData, error } = await client
    .from('campus_jobs')
    .update(patch)
    .eq('id', driveId)
    .select(JOB_COLUMNS)
    .maybeSingle()

  if (error) {
    sendDbError(res, 500, 'update_failed', 'Could not save the changes.', error)
    return
  }
  if (!rawData) {
    sendError(res, 404, 'not_found', 'Drive not found')
    return
  }

  const data = rawData as unknown as JobRow

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'drive_updated_by_admin',
    targetType: 'placement_drive',
    targetId: driveId,
    metadata: { company: data.company, title: data.title, updates: Object.keys(patch) },
    ipAddress: getClientIp(req),
  })

  res.status(200).json(data)
}

export async function closeAdminDriveHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const driveId = getParam(req, 'id')
  if (!driveId) {
    sendError(res, 400, 'invalid_id', 'Drive ID is required')
    return
  }

  const { data: rawData, error } = await client
    .from('campus_jobs')
    .update({ status: 'closed' })
    .eq('id', driveId)
    .select(JOB_COLUMNS)
    .maybeSingle()

  if (error) {
    sendDbError(res, 500, 'close_failed', 'Could not close the placement drive.', error)
    return
  }
  if (!rawData) {
    sendError(res, 404, 'not_found', 'Drive not found')
    return
  }

  const data = rawData as unknown as JobRow

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'drive_closed_by_admin',
    targetType: 'placement_drive',
    targetId: driveId,
    metadata: { company: data.company, title: data.title },
    ipAddress: getClientIp(req),
  })

  res.status(200).json(data)
}

export async function listDriveApplicationsHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const driveId = getParam(req, 'id')
  if (!driveId) {
    sendError(res, 400, 'invalid_id', 'Drive ID is required')
    return
  }

  const { limit, offset } = parseAdminPage(req)

  const { data, error } = await client
    .from('job_applications')
    .select(APPLICATION_COLUMNS)
    .eq('job_id', driveId)
    .order('applied_at', { ascending: false })
    .range(offset, offset + limit - 1)

  if (error) {
    sendDbError(res, 500, 'applications_fetch_failed', 'Could not load applications.', error)
    return
  }

  res.status(200).json(data ?? [])
}

export async function updateAdminApplicationStatusHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res)
  if (!client) return

  const driveId = getParam(req, 'id')
  const appId = getParam(req, 'appId')
  const { status } = req.body ?? {}

  if (!driveId || !appId) {
    sendError(res, 400, 'invalid_id', 'Drive ID and Application ID are required')
    return
  }
  if (!['Applied', 'Under Review', 'Shortlisted', 'Rejected'].includes(status)) {
    sendError(res, 400, 'invalid_status', 'Invalid application status')
    return
  }

  const { data: rawData, error } = await client
    .from('job_applications')
    .update({ status })
    .eq('id', appId)
    .eq('job_id', driveId)
    .select(APPLICATION_COLUMNS)
    .maybeSingle()

  if (error) {
    sendDbError(res, 500, 'update_failed', 'Could not save the changes.', error)
    return
  }
  if (!rawData) {
    sendError(res, 404, 'not_found', 'Application not found for this drive')
    return
  }

  const data = rawData as unknown as ApplicationRow

  await recordAuditLog({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'application_status_updated_by_admin',
    targetType: 'application',
    targetId: appId,
    metadata: { driveId, newStatus: status, studentId: data.student_id },
    ipAddress: getClientIp(req),
  })

  res.status(200).json(data)
}

// ============================================================================
// 6. AUDIT LOGS
// ============================================================================

export async function listAuditLogsHandler(req: Request, res: Response): Promise<void> {
  const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50
  const rawOffset = typeof req.query.offset === 'string' ? Number(req.query.offset) : 0
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 50
  const offset = Number.isFinite(rawOffset) ? Math.max(Math.trunc(rawOffset), 0) : 0
  const action = typeof req.query.action === 'string' ? req.query.action : undefined
  const targetType = typeof req.query.targetType === 'string' ? req.query.targetType : undefined

  const result = await fetchAuditLogs({ limit, offset, action, targetType })
  res.status(200).json(result)
}

// ============================================================================
// 7. ALL USERS (SUPER ADMIN)
// ============================================================================

export async function listUsersHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res, req)
  if (!client) return

  try {
    const role = typeof req.query.role === 'string' ? req.query.role : null
    const collegeId = typeof req.query.collegeId === 'string' ? req.query.collegeId : null
    const rawSearch = typeof req.query.search === 'string' ? req.query.search.trim() : ''
    const search = rawSearch.replace(/[(),*"\\]/g, ' ').trim()
    const { limit, offset } = parseAdminPage(req)

    let query = client
      .from('profiles')
      .select('id, email, full_name, phone, role, approval_status, rejection_reason, college_id, designation, department, branch, grad_year, roll_number, college_verification_status, created_at, updated_at')
      .order('created_at', { ascending: false })

    if (role && ['student', 'placement-officer', 'super_admin'].includes(role)) {
      query = query.eq('role', role)
    }
    if (collegeId) {
      query = query.eq('college_id', collegeId)
    }
    if (search) {
      const pattern = `%${search}%`
      query = query.or([
        `full_name.ilike.${pattern}`,
        `email.ilike.${pattern}`,
        `branch.ilike.${pattern}`,
        `roll_number.ilike.${pattern}`,
      ].join(','))
    }

    const { data: users, error } = await query.range(offset, offset + limit - 1)
    if (error) {
      sendDbError(res, 500, 'users_fetch_failed', 'Could not load users.', error)
      return
    }

    const { data: colleges } = await client.from('colleges').select('id, name')
    const collegeMap = new Map((colleges ?? []).map(c => [c.id, c.name]))

    const result = (users ?? []).map(u => ({
      ...u,
      collegeName: u.college_id ? collegeMap.get(u.college_id) ?? 'Unknown College' : 'Unassigned',
    }))

    res.status(200).json(result)
  } catch (err) {
    console.error('[admin.users] Failed to list users:', err)
    sendError(res, 500, 'users_error', 'Failed to retrieve users')
  }
}

export async function getUserDetailsHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res, req)
  if (!client) return

  const userId = getParam(req, 'id')
  if (!userId) {
    sendError(res, 400, 'invalid_id', 'User ID is required')
    return
  }

  try {
    const { data: user, error } = await client
      .from('profiles')
      .select('id, email, full_name, phone, role, approval_status, rejection_reason, college_id, designation, department, branch, grad_year, roll_number, college_verification_status, college_verification_reason, verified_by, verified_at, created_at, updated_at')
      .eq('id', userId)
      .maybeSingle()

    if (error) {
      sendDbError(res, 500, 'user_fetch_failed', 'Could not load the user.', error)
      return
    }
    if (!user) {
      sendError(res, 404, 'not_found', 'User not found')
      return
    }

    let collegeName = 'Unassigned'
    if (user.college_id) {
      const { data: college } = await client.from('colleges').select('name').eq('id', user.college_id).maybeSingle()
      if (college) collegeName = college.name
    }

    res.status(200).json({ ...user, collegeName })
  } catch (err) {
    console.error('[admin.users] Failed to get user details:', err)
    sendError(res, 500, 'user_details_error', 'Failed to retrieve user')
  }
}

// ============================================================================
// 8. PRACTICE QUESTIONS (SUPER ADMIN)
// ============================================================================

const PRACTICE_QUESTION_ADMIN_COLUMNS =
  'id, kind, branch, category, topic, difficulty, prompt, options, correct_index, ' +
  'explanation, is_active, source, created_at'

export async function listPracticeQuestionsHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res, req)
  if (!client) return

  try {
    const kind = typeof req.query.kind === 'string' ? req.query.kind : null
    const branch = typeof req.query.branch === 'string' ? req.query.branch : null
    const category = typeof req.query.category === 'string' ? req.query.category : null
    const difficulty = typeof req.query.difficulty === 'string' ? req.query.difficulty : null
    const isActiveRaw = typeof req.query.isActive === 'string' ? req.query.isActive.toLowerCase() : null
    const rawSearch = typeof req.query.search === 'string' ? req.query.search.trim() : ''
    const search = rawSearch.replace(/[(),*"\\]/g, ' ').trim()
    const { limit, offset } = parseAdminPage(req)

    let query = client
      .from('practice_questions')
      .select(PRACTICE_QUESTION_ADMIN_COLUMNS)
      .order('created_at', { ascending: false })

    if (kind && ['branch_mcq', 'aptitude'].includes(kind)) {
      query = query.eq('kind', kind)
    }
    if (branch) {
      query = query.eq('branch', branch)
    }
    if (category) {
      query = query.eq('category', category)
    }
    if (difficulty && ['easy', 'medium', 'hard'].includes(difficulty)) {
      query = query.eq('difficulty', difficulty)
    }
    if (isActiveRaw === 'true' || isActiveRaw === 'false') {
      query = query.eq('is_active', isActiveRaw === 'true')
    }
    if (search) {
      const pattern = `%${search}%`
      query = query.or([
        `prompt.ilike.${pattern}`,
        `category.ilike.${pattern}`,
        `topic.ilike.${pattern}`,
      ].join(','))
    }

    const { data: questions, error } = await query.range(offset, offset + limit - 1)
    if (error) {
      sendDbError(res, 500, 'questions_fetch_failed', 'Could not load practice questions.', error)
      return
    }

    res.status(200).json(questions ?? [])
  } catch (err) {
    console.error('[admin.practice] Failed to list questions:', err)
    sendError(res, 500, 'questions_error', 'Failed to retrieve practice questions')
  }
}

export async function getPracticeQuestionHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res, req)
  if (!client) return

  const questionId = getParam(req, 'id')
  if (!questionId) {
    sendError(res, 400, 'invalid_id', 'Question ID is required')
    return
  }

  const { data, error } = await client
    .from('practice_questions')
    .select(PRACTICE_QUESTION_ADMIN_COLUMNS)
    .eq('id', questionId)
    .maybeSingle()

  if (error) {
    sendDbError(res, 500, 'question_fetch_failed', 'Could not load the practice question.', error)
    return
  }
  if (!data) {
    sendError(res, 404, 'not_found', 'Practice question not found')
    return
  }

  res.status(200).json(data)
}

// ============================================================================
// 9. INTERVIEWS (SUPER ADMIN)
// ============================================================================

export async function listInterviewsHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res, req)
  if (!client) return

  try {
    const status = typeof req.query.status === 'string' ? req.query.status : null
    const interviewType = typeof req.query.interviewType === 'string' ? req.query.interviewType : null
    const { limit, offset } = parseAdminPage(req)

    let query = client
      .from('interview_sessions')
      .select('id, student_id, interview_type, mode, difficulty, experience, target_role, target_company, status, overall_score, started_at, completed_at, created_at')
      .order('started_at', { ascending: false })

    if (status && ['in_progress', 'completed', 'abandoned'].includes(status)) {
      query = query.eq('status', status)
    }
    if (interviewType) {
      query = query.eq('interview_type', interviewType)
    }

    const { data: sessions, error } = await query.range(offset, offset + limit - 1)
    if (error) {
      sendDbError(res, 500, 'interviews_fetch_failed', 'Could not load interviews.', error)
      return
    }

    const studentIds = [...new Set((sessions ?? []).map((s: { student_id: string }) => s.student_id).filter(Boolean))]
    const { data: profiles } = studentIds.length > 0
      ? await client.from('profiles').select('id, email, full_name').in('id', studentIds)
      : { data: [] }
    const profileMap = new Map((profiles ?? []).map((p: { id: string; email: string | null; full_name: string | null }) => [p.id, p]))

    const result = (sessions ?? []).map((s: Record<string, unknown>) => ({
      ...s,
      studentName: profileMap.get(s.student_id as string)?.full_name ?? 'Unknown',
      studentEmail: profileMap.get(s.student_id as string)?.email ?? null,
    }))

    res.status(200).json(result)
  } catch (err) {
    console.error('[admin.interviews] Failed to list interviews:', err)
    sendError(res, 500, 'interviews_error', 'Failed to retrieve interviews')
  }
}

export async function getInterviewDetailsHandler(req: Request, res: Response): Promise<void> {
  const client = getAdminClient(res, req)
  if (!client) return

  const interviewId = getParam(req, 'id')
  if (!interviewId) {
    sendError(res, 400, 'invalid_id', 'Interview ID is required')
    return
  }

  try {
    const { data: session, error } = await client
      .from('interview_sessions')
      .select('id, student_id, interview_type, mode, difficulty, experience, target_role, target_company, status, overall_score, skill_scores, strengths, improvement_areas, started_at, completed_at, created_at')
      .eq('id', interviewId)
      .maybeSingle()

    if (error) {
      sendDbError(res, 500, 'interview_fetch_failed', 'Could not load the interview.', error)
      return
    }
    if (!session) {
      sendError(res, 404, 'not_found', 'Interview session not found')
      return
    }

    const { data: turns } = await client
      .from('interview_turns')
      .select('question_index, question_text, question_difficulty, question_topic, question_source, created_at')
      .eq('session_id', interviewId)
      .order('question_index', { ascending: true })

    const { data: evaluations } = await client
      .from('interview_turn_evaluations')
      .select('question_index, status, score, summary')
      .eq('session_id', interviewId)
      .order('question_index', { ascending: true })

    res.status(200).json({ session, turns: turns ?? [], evaluations: evaluations ?? [] })
  } catch (err) {
    console.error('[admin.interviews] Failed to get interview details:', err)
    sendError(res, 500, 'interview_details_error', 'Failed to retrieve interview details')
  }
}
