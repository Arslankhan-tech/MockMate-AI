import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../lib/auth'
import {
  deleteResumeHistoryItem,
  getResumeHistoryItem,
  listResumeHistory,
  type ResumeAnalysisDetail,
  type ResumeAnalysisSummary,
} from '../lib/resumeHistory'

// Server-backed resume analysis history for the signed-in user.
//
// The local store in `resumeStore.ts` stays as a fast cache for the most recent
// report; this hook is the source of truth for the full history.

export interface UseResumeHistory {
  items: ResumeAnalysisSummary[]
  loading: boolean
  error: string | null
  loaded: boolean
  refresh: () => Promise<void>
  open: (id: string) => Promise<ResumeAnalysisDetail | null>
  remove: (id: string) => Promise<boolean>
}

export function useResumeHistory(enabled = true): UseResumeHistory {
  const { session, configured } = useAuth()
  const token = session?.access_token ?? null

  const [items, setItems] = useState<ResumeAnalysisSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const refresh = useCallback(async () => {
    if (!enabled || !configured || !token) {
      setItems([])
      setLoaded(true)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const rows = await listResumeHistory(token, { limit: 20 })
      if (!mounted.current) return
      setItems(rows)
    } catch {
      if (!mounted.current) return
      setError('Could not load your resume history.')
    } finally {
      if (mounted.current) {
        setLoading(false)
        setLoaded(true)
      }
    }
  }, [enabled, configured, token])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const open = useCallback(
    async (id: string): Promise<ResumeAnalysisDetail | null> => {
      if (!token) return null
      try {
        return await getResumeHistoryItem(token, id)
      } catch {
        return null
      }
    },
    [token],
  )

  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      if (!token) return false
      const previous = items
      setItems((current) => current.filter((item) => item.id !== id))
      try {
        await deleteResumeHistoryItem(token, id)
        return true
      } catch {
        if (mounted.current) setItems(previous)
        return false
      }
    },
    [items, token],
  )

  return { items, loading, error, loaded, refresh, open, remove }
}
