import type { SupabaseClient } from '@supabase/supabase-js'

// Placement-officer analytics.
//
// Everything here is scoped by `college_id = req.auth.collegeId`, and RLS is
// the second gate: an officer's token can only read profiles, jobs, applications
// and interview sessions belonging to their own college. Officer A can never
// observe Officer B's college, because neither the query filter nor the policy
// would return a row.
//
// Metrics that cannot be computed from persisted rows are returned as `null`
// with a `reason` so the UI can show "Not available yet" instead of a fake 0.

export const OFFICER_READINESS_WEEKS = 8

export interface OfficerPipelineCounts {
  applied: number
  underReview: number
  shortlisted: number
  rejected: number
}

export interface OfficerReadinessPoint {
  /** ISO week start (Monday) for the bucket. */
  weekStart: string
  /** Mean overall interview score for that week, or null when nothing scored. */
  averageScore: number | null
  completedInterviews: number
}

export interface OfficerAnalyticsResponse {
  generatedAt: string
  collegeId: string
  students: {
    total: number
    /** Students with a declared CGPA and zero active backlogs. */
    eligible: number
    /** Students who have not declared CGPA or backlog count. */
    profileIncomplete: number
    withCgpa: number
    averageCgpa: number | null
  }
  jobs: {
    published: number
    draft: number
    closed: number
    acceptingApplications: number
  }
  applications: {
    total: number
    pipeline: OfficerPipelineCounts
    /** Applications with no recorded status beyond "Applied". */
    awaitingReview: number
    uniqueStudents: number
  }
  interviews: {
    total: number
    completed: number
    averageScore: number | null
    /** Students who have completed at least one interview. */
    studentsInterviewed: number
  }
  readinessTrend: OfficerReadinessPoint[]
  /** Metrics that could not be computed, with an honest explanation. */
  unavailable: Array<{ metric: string; reason: string }>
}

interface StudentRow {
  id: string
  cgpa: number | string | null
  active_backlogs: number | string | null
}

interface JobRowLite {
  status: string
  application_deadline: string | null
}

interface ApplicationRowLite {
  student_id: string
  status: string
}

interface SessionRowLite {
  student_id: string
  status: string
  overall_score: number | string | null
  started_at: string
}

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null
  const total = values.reduce((sum, value) => sum + value, 0)
  return Math.round((total / values.length) * 10) / 10
}

// Monday-based week start, matching the ISO week the rest of the app uses.
function weekStartISO(date: Date): string {
  const copy = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const day = copy.getUTCDay() // 0 = Sunday
  const diff = day === 0 ? -6 : 1 - day
  copy.setUTCDate(copy.getUTCDate() + diff)
  return copy.toISOString().slice(0, 10)
}

export function buildOfficerAnalytics(input: {
  collegeId: string
  today: string
  generatedAt: string
  students: StudentRow[]
  jobs: JobRowLite[]
  applications: ApplicationRowLite[]
  sessions: SessionRowLite[]
  weeks: number
}): OfficerAnalyticsResponse {
  const { students, jobs, applications, sessions } = input

  const totalStudents = students.length
  const withCgpaRows = students.filter((row) => toNumber(row.cgpa) !== null)
  const cgpaValues = withCgpaRows
    .map((row) => toNumber(row.cgpa))
    .filter((value): value is number => value !== null)

  const eligible = students.filter((row) => {
    const cgpa = toNumber(row.cgpa)
    const backlogs = toNumber(row.active_backlogs)
    return cgpa !== null && backlogs !== null && backlogs === 0
  }).length

  const profileIncomplete = students.filter(
    (row) => toNumber(row.cgpa) === null || toNumber(row.active_backlogs) === null,
  ).length

  const publishedJobs = jobs.filter((job) => job.status === 'published')
  const accepting = publishedJobs.filter(
    (job) => job.application_deadline !== null && job.application_deadline >= input.today,
  )

  const pipeline: OfficerPipelineCounts = {
    applied: 0,
    underReview: 0,
    shortlisted: 0,
    rejected: 0,
  }
  for (const row of applications) {
    switch (row.status) {
      case 'Under Review':
        pipeline.underReview += 1
        break
      case 'Shortlisted':
        pipeline.shortlisted += 1
        break
      case 'Rejected':
        pipeline.rejected += 1
        break
      default:
        pipeline.applied += 1
    }
  }

  const uniqueApplicants = new Set(applications.map((row) => row.student_id)).size

  const completedSessions = sessions.filter((row) => row.status === 'completed')
  const scored = completedSessions
    .map((row) => toNumber(row.overall_score))
    .filter((value): value is number => value !== null)

  const interviewedStudents = new Set(completedSessions.map((row) => row.student_id)).size

  // Readiness trend: mean completed-interview score per ISO week, newest last.
  const bucketCount = Math.max(1, Math.min(input.weeks, 52))
  const buckets = new Map<string, number[]>()
  const orderedWeeks: string[] = []
  const anchor = new Date(`${input.today}T00:00:00Z`)
  for (let index = bucketCount - 1; index >= 0; index -= 1) {
    const cursor = new Date(anchor)
    cursor.setUTCDate(cursor.getUTCDate() - index * 7)
    const key = weekStartISO(cursor)
    orderedWeeks.push(key)
    buckets.set(key, [])
  }

  const completedByWeek = new Map<string, number>()
  for (const row of completedSessions) {
    const score = toNumber(row.overall_score)
    if (score === null) continue
    const key = weekStartISO(new Date(row.started_at))
    if (!buckets.has(key)) continue
    buckets.get(key)!.push(score)
    completedByWeek.set(key, (completedByWeek.get(key) ?? 0) + 1)
  }

  const readinessTrend: OfficerReadinessPoint[] = orderedWeeks.map((weekStart) => ({
    weekStart,
    averageScore: mean(buckets.get(weekStart) ?? []),
    completedInterviews: completedByWeek.get(weekStart) ?? 0,
  }))

  const unavailable: Array<{ metric: string; reason: string }> = []
  if (sessions.length === 0) {
    unavailable.push({
      metric: 'interviewPerformance',
      reason: 'No interview sessions recorded for this college yet.',
    })
  }
  if (scored.length === 0) {
    unavailable.push({
      metric: 'averageInterviewScore',
      reason: 'No completed interview has a recorded score yet.',
    })
  }
  if (applications.length === 0) {
    unavailable.push({
      metric: 'placementPipeline',
      reason: 'No applications have been submitted to this college’s drives yet.',
    })
  }
  if (cgpaValues.length === 0) {
    unavailable.push({
      metric: 'averageCgpa',
      reason: 'No student has declared a CGPA yet.',
    })
  }

  return {
    generatedAt: input.generatedAt,
    collegeId: input.collegeId,
    students: {
      total: totalStudents,
      eligible,
      profileIncomplete,
      withCgpa: cgpaValues.length,
      averageCgpa: mean(cgpaValues),
    },
    jobs: {
      published: publishedJobs.length,
      draft: jobs.filter((job) => job.status === 'draft').length,
      closed: jobs.filter((job) => job.status === 'closed').length,
      acceptingApplications: accepting.length,
    },
    applications: {
      total: applications.length,
      pipeline,
      awaitingReview: pipeline.applied,
      uniqueStudents: uniqueApplicants,
    },
    interviews: {
      total: sessions.length,
      completed: completedSessions.length,
      averageScore: mean(scored),
      studentsInterviewed: interviewedStudents,
    },
    readinessTrend,
    unavailable,
  }
}

// Fetch the raw rows for one college. Every query is filtered by college and
// additionally constrained by RLS through the caller's token.
export async function fetchOfficerAnalytics(
  client: SupabaseClient,
  collegeId: string,
  today: string,
): Promise<{
  students: StudentRow[]
  jobs: JobRowLite[]
  applications: ApplicationRowLite[]
  sessions: SessionRowLite[]
  errors: string[]
}> {
  const errors: string[] = []

  const studentsResult = await client
    .from('profiles')
    .select('id, cgpa, active_backlogs')
    .eq('college_id', collegeId)
    .eq('role', 'student')
    .limit(5000)
  if (studentsResult.error) errors.push('students')

  const jobsResult = await client
    .from('campus_jobs')
    .select('status, application_deadline')
    .eq('college_id', collegeId)
    .limit(2000)
  if (jobsResult.error) errors.push('jobs')

  const applicationsResult = await client
    .from('job_applications')
    .select('student_id, status, job:campus_jobs!inner(college_id)')
    .eq('job.college_id', collegeId)
    .limit(10000)
  if (applicationsResult.error) errors.push('applications')

  // RLS restricts this to students of the officer's college.
  const sessionsResult = await client
    .from('interview_sessions')
    .select('student_id, status, overall_score, started_at')
    .gte('started_at', isoWeeksAgo(today, OFFICER_READINESS_WEEKS))
    .limit(10000)
  if (sessionsResult.error) errors.push('interviews')

  return {
    students: (studentsResult.data ?? []) as unknown as StudentRow[],
    jobs: (jobsResult.data ?? []) as unknown as JobRowLite[],
    applications: (applicationsResult.data ?? []) as unknown as ApplicationRowLite[],
    sessions: (sessionsResult.data ?? []) as unknown as SessionRowLite[],
    errors,
  }
}

function isoWeeksAgo(today: string, weeks: number): string {
  const date = new Date(`${today}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - weeks * 7)
  return date.toISOString()
}
