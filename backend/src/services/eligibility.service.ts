// Server-authoritative job eligibility.
//
// The rules live here once and are used by two callers:
//   * `GET /api/jobs/:id/eligibility` — a read-only preview for the UI
//   * `POST /api/jobs/:id/applications` — the gate that actually blocks a write
//
// The database trigger `enforce_application_eligibility()` (migration
// 20260119000000) repeats the CGPA / backlog rules as defence in depth, so a
// client that never touches this endpoint still cannot slip past them.
//
// A student's CGPA and backlog count are read from `public.profiles` by the
// caller and passed in here; nothing in this module reads the request body.
// An undeclared value is *not* treated as a pass: if a job sets a minimum and
// the student has not declared their CGPA, the verdict is "not eligible" with
// a specific reason the UI can turn into "add your CGPA to apply".

export type EligibilityReason =
  | 'eligible'
  | 'job_not_open'
  | 'application_closed'
  | 'external_application_required'
  | 'not_your_college'
  | 'college_verification_required'
  | 'branch_not_eligible'
  | 'cgpa_missing'
  | 'cgpa_below_minimum'
  | 'backlogs_missing'
  | 'too_many_backlogs'

export interface EligibilityInput {
  job: {
    status: string
    job_type: string
    college_id: string | null
    application_deadline: string | null
    application_link: string | null
    branches: string[] | null
    min_cgpa: number | string | null
    allowed_backlogs: number | string | null
  }
  student: {
    collegeId: string | null
    collegeVerificationStatus: 'pending' | 'verified' | 'rejected' | null
    branch: string | null
    cgpa: number | string | null
    activeBacklogs: number | string | null
  }
  /** Today in `YYYY-MM-DD`, injected so the check is deterministic in tests. */
  today: string
}

export interface EligibilityResult {
  eligible: boolean
  reason: EligibilityReason
  /** Human-readable explanation safe to show directly in the UI. */
  message: string
  /** The job's declared thresholds, echoed so the UI can show what is required. */
  requirements: {
    minCgpa: number | null
    allowedBacklogs: number | null
    branches: string[]
  }
  /** The student's declared values, so the UI can show the gap. */
  student: {
    cgpa: number | null
    activeBacklogs: number | null
  }
}

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeBranch(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function result(
  reason: EligibilityReason,
  message: string,
  input: EligibilityInput,
): EligibilityResult {
  const minCgpa = toNumber(input.job.min_cgpa)
  const allowedBacklogs = toNumber(input.job.allowed_backlogs)
  return {
    eligible: reason === 'eligible',
    reason,
    message,
    requirements: {
      minCgpa: minCgpa !== null && minCgpa > 0 ? minCgpa : null,
      allowedBacklogs,
      branches: Array.isArray(input.job.branches) ? input.job.branches : [],
    },
    student: {
      cgpa: toNumber(input.student.cgpa),
      activeBacklogs: toNumber(input.student.activeBacklogs),
    },
  }
}

// Evaluate every eligibility rule, in the order a student would hit them.
// The first failing rule wins so the message is specific.
export function evaluateJobEligibility(input: EligibilityInput): EligibilityResult {
  const { job, student } = input

  if (job.status !== 'published') {
    return result('job_not_open', 'This job is not accepting applications.', input)
  }

  if (!job.application_deadline || job.application_deadline < input.today) {
    return result('application_closed', 'The application deadline has passed.', input)
  }

  if (job.application_link) {
    return result(
      'external_application_required',
      'This job uses an external application link. Apply through the employer.',
      input,
    )
  }

  if (job.job_type === 'In-Campus') {
    if (!student.collegeId || job.college_id !== student.collegeId) {
      return result('not_your_college', 'This job is only open to students of its college.', input)
    }
    if (student.collegeVerificationStatus !== 'verified') {
      return result(
        'college_verification_required',
        student.collegeVerificationStatus === 'rejected'
          ? 'Your college verification was rejected. Contact your placement officer.'
          : 'Your college enrollment verification is pending approval by your placement officer.',
        input,
      )
    }
  }

  const branches = Array.isArray(job.branches) ? job.branches : []
  const branch = student.branch?.trim() ?? ''
  if (
    branches.length > 0 &&
    branch &&
    !branches.some((candidate) => normalizeBranch(candidate) === normalizeBranch(branch))
  ) {
    return result('branch_not_eligible', 'Your branch is not eligible for this job.', input)
  }

  const minCgpa = toNumber(job.min_cgpa)
  const cgpa = toNumber(student.cgpa)
  if (minCgpa !== null && minCgpa > 0) {
    if (cgpa === null) {
      return result(
        'cgpa_missing',
        `Add your CGPA to your profile to apply — this job requires at least ${minCgpa.toFixed(2)}.`,
        input,
      )
    }
    if (cgpa < minCgpa) {
      return result(
        'cgpa_below_minimum',
        `This job requires a minimum CGPA of ${minCgpa.toFixed(2)}; yours is ${cgpa.toFixed(2)}.`,
        input,
      )
    }
  }

  const allowedBacklogs = toNumber(job.allowed_backlogs)
  const activeBacklogs = toNumber(student.activeBacklogs)
  if (allowedBacklogs !== null) {
    if (activeBacklogs === null) {
      if (allowedBacklogs === 0) {
        return result(
          'backlogs_missing',
          'Add your active backlog count to your profile to apply — this job allows none.',
          input,
        )
      }
    } else if (activeBacklogs > allowedBacklogs) {
      return result(
        'too_many_backlogs',
        allowedBacklogs === 0
          ? 'This job allows no active backlogs.'
          : `This job allows at most ${allowedBacklogs} active backlog(s); you have ${activeBacklogs}.`,
        input,
      )
    }
  }

  return result('eligible', 'You are eligible to apply.', input)
}

// HTTP status and error code for a failing verdict. Kept next to the rules so
// the controller and the preview endpoint cannot drift apart.
export function eligibilityHttpStatus(reason: EligibilityReason): number {
  switch (reason) {
    case 'eligible':
      return 200
    case 'job_not_open':
    case 'application_closed':
      return 409
    case 'external_application_required':
      return 422
    default:
      return 403
  }
}
