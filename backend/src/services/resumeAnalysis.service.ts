import type { SupabaseClient } from '@supabase/supabase-js'
import type { ResumeAnalysis } from '../utils/resumeValidation.js'

// Persisted resume analysis history.
//
// Only the validated analysis document is stored — never the uploaded file,
// never the extracted resume text. `file_name` is kept for display so a
// student can tell two uploads apart. Rows are owner-scoped by RLS and by an
// explicit `user_id` filter, so there is no cross-user access.

export const RESUME_ANALYSIS_COLUMNS =
  'id, user_id, job_id, job_title, file_name, overall_score, ats_score, analysis, created_at'

export interface ResumeAnalysisRow {
  id: string
  user_id: string
  job_id: string | null
  job_title: string | null
  file_name: string | null
  overall_score: number | string
  ats_score: number | string | null
  analysis: unknown
  created_at: string
}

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

export const HISTORY_LIMIT_DEFAULT = 20
export const HISTORY_LIMIT_MAX = 50

function toScore(value: number | string | null): number | null {
  if (value === null || value === undefined) return null
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return null
  return Math.round(parsed)
}

// The ATS assessment in the analysis document is qualitative, not numeric.
// If the model returned a criterion explicitly about ATS, that score is used;
// otherwise the column stays null and the UI shows "Not scored".
function deriveAtsScore(analysis: ResumeAnalysis): number | null {
  const breakdown = Array.isArray(analysis.scoreBreakdown) ? analysis.scoreBreakdown : []
  const match = breakdown.find((criterion) => /\bats\b/i.test(criterion.criterion ?? ''))
  if (!match) return null
  const score = Number(match.score)
  if (!Number.isFinite(score)) return null
  return Math.max(0, Math.min(100, Math.round(score)))
}

export function mapAnalysisSummary(row: ResumeAnalysisRow): ResumeAnalysisSummary {
  return {
    id: row.id,
    jobId: row.job_id ?? null,
    jobTitle: row.job_title ?? null,
    fileName: row.file_name ?? null,
    overallScore: toScore(row.overall_score) ?? 0,
    atsScore: toScore(row.ats_score),
    createdAt: row.created_at,
  }
}

export function mapAnalysisDetail(row: ResumeAnalysisRow): ResumeAnalysisDetail {
  return {
    ...mapAnalysisSummary(row),
    analysis: row.analysis as ResumeAnalysis,
  }
}

export interface PersistAnalysisInput {
  userId: string
  jobTitle: string | null
  fileName: string | null
  analysis: ResumeAnalysis
}

// Store one analysis. Uses the caller's token-scoped client: the insert policy
// only allows `user_id = auth.uid()`.
export async function persistResumeAnalysis(
  client: SupabaseClient,
  input: PersistAnalysisInput,
) {
  const analysis = input.analysis
  const atsScore = deriveAtsScore(analysis)

  return client
    .from('resume_analyses')
    .insert({
      user_id: input.userId,
      job_id: null,
      job_title: input.jobTitle,
      file_name: input.fileName,
      overall_score: Math.max(0, Math.min(100, Math.round(analysis.overallScore))),
      ats_score: atsScore,
      analysis,
    })
    .select(RESUME_ANALYSIS_COLUMNS)
    .maybeSingle()
}

export async function listResumeAnalyses(
  client: SupabaseClient,
  userId: string,
  limit: number = HISTORY_LIMIT_DEFAULT,
) {
  const capped = Math.min(Math.max(limit, 1), HISTORY_LIMIT_MAX)
  return client
    .from('resume_analyses')
    .select(RESUME_ANALYSIS_COLUMNS)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(capped)
}

export async function getResumeAnalysis(
  client: SupabaseClient,
  userId: string,
  id: string,
) {
  return client
    .from('resume_analyses')
    .select(RESUME_ANALYSIS_COLUMNS)
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle()
}

export async function deleteResumeAnalysis(
  client: SupabaseClient,
  userId: string,
  id: string,
) {
  return client
    .from('resume_analyses')
    .delete()
    .eq('id', id)
    .eq('user_id', userId)
    .select('id')
    .maybeSingle()
}
