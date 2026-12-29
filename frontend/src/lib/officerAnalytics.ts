// Typed client for the college-scoped placement-officer analytics endpoint.
//
//   GET /api/analytics/officer
//
// The backend derives the college from the verified session. No college id is
// ever sent from the browser, so an officer can only ever read their own
// college's aggregates.

import { apiRequest } from './api'

export interface OfficerPipelineCounts {
  applied: number
  underReview: number
  shortlisted: number
  rejected: number
}

export interface OfficerReadinessPoint {
  weekStart: string
  averageScore: number | null
  completedInterviews: number
}

export interface OfficerAnalytics {
  generatedAt: string
  collegeId: string
  students: {
    total: number
    eligible: number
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
    awaitingReview: number
    uniqueStudents: number
  }
  interviews: {
    total: number
    completed: number
    averageScore: number | null
    studentsInterviewed: number
  }
  readinessTrend: OfficerReadinessPoint[]
  unavailable: Array<{ metric: string; reason: string }>
}

export async function getOfficerAnalytics(accessToken: string): Promise<OfficerAnalytics> {
  return apiRequest('/api/analytics/officer', { accessToken })
}
