// Typed client for persisted resume analysis history.
//
//   GET    /api/resume/history        -> summaries, newest first
//   GET    /api/resume/history/:id    -> one stored analysis (full report)
//   DELETE /api/resume/history/:id    -> remove one stored analysis
//
// Every row is owner-scoped by RLS and by an explicit user filter on the
// server. The stored document is the analysis the model returned — never the
// uploaded file and never the extracted resume text.

import { apiRequest } from './api'
import type { ResumeAnalysis } from './resume'

export interface ResumeAnalysisSummary {
  id: string
  jobId: string | null
  jobTitle: string | null
  fileName: string | null
  overallScore: number
  atsScore: number | null
  createdAt: string
}

export interface ResumeAnalysisDetail extends ResumeAnalysisSummary {
  analysis: ResumeAnalysis
}

export function listResumeHistory(
  accessToken: string,
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<ResumeAnalysisSummary[]> {
  const query = options.limit ? `?limit=${encodeURIComponent(String(options.limit))}` : ''
  return apiRequest<ResumeAnalysisSummary[]>(`/api/resume/history${query}`, {
    accessToken,
    signal: options.signal,
  })
}

export function getResumeHistoryItem(
  accessToken: string,
  id: string,
): Promise<ResumeAnalysisDetail> {
  return apiRequest<ResumeAnalysisDetail>(`/api/resume/history/${encodeURIComponent(id)}`, {
    accessToken,
  })
}

export function deleteResumeHistoryItem(accessToken: string, id: string): Promise<void> {
  return apiRequest<void>(`/api/resume/history/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    accessToken,
  })
}
