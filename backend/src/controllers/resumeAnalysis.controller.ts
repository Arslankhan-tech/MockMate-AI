import type { Request, Response } from 'express'
import { sendDbError, sendError } from '../utils/http.js'
import {
  deleteResumeAnalysis,
  getResumeAnalysis,
  HISTORY_LIMIT_DEFAULT,
  HISTORY_LIMIT_MAX,
  listResumeAnalyses,
  mapAnalysisDetail,
  mapAnalysisSummary,
  type ResumeAnalysisRow,
} from '../services/resumeAnalysis.service.js'

function routeId(req: Request): string {
  const raw = req.params.id
  return typeof raw === 'string' ? raw : ''
}

function parseLimit(req: Request): number {
  const raw = req.query.limit
  const value = typeof raw === 'string' ? Number(raw) : NaN
  if (!Number.isFinite(value) || value <= 0) return HISTORY_LIMIT_DEFAULT
  return Math.min(Math.floor(value), HISTORY_LIMIT_MAX)
}

// GET /api/resume/history — the caller's own analyses, newest first.
export async function listHistoryHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const { data, error } = await listResumeAnalyses(client, auth.userId, parseLimit(req))
  if (error) {
    sendDbError(res, 500, 'resume_history_read_failed', 'Could not load your resume history.', error)
    return
  }

  const rows = (data ?? []) as unknown as ResumeAnalysisRow[]
  res.status(200).json(rows.map(mapAnalysisSummary))
}

// GET /api/resume/history/:id — one stored analysis, including the full report.
export async function getHistoryItemHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const id = routeId(req)
  if (!id) {
    sendError(res, 400, 'invalid_id', 'An analysis id is required.')
    return
  }

  const { data, error } = await getResumeAnalysis(client, auth.userId, id)
  if (error) {
    sendDbError(res, 500, 'resume_history_read_failed', 'Could not load this analysis.', error)
    return
  }
  if (!data) {
    sendError(res, 404, 'analysis_not_found', 'Analysis not found.')
    return
  }

  res.status(200).json(mapAnalysisDetail(data as unknown as ResumeAnalysisRow))
}

// DELETE /api/resume/history/:id — remove one stored analysis.
export async function deleteHistoryItemHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const id = routeId(req)
  if (!id) {
    sendError(res, 400, 'invalid_id', 'An analysis id is required.')
    return
  }

  const { data, error } = await deleteResumeAnalysis(client, auth.userId, id)
  if (error) {
    sendDbError(res, 500, 'resume_history_delete_failed', 'Could not delete this analysis.', error)
    return
  }
  if (!data) {
    sendError(res, 404, 'analysis_not_found', 'Analysis not found.')
    return
  }

  res.status(204).end()
}
