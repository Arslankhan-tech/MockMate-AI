import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../lib/auth'
import { ApiError } from '../lib/api'
import { getOfficerAnalytics, type OfficerAnalytics } from '../lib/officerAnalytics'

export interface UseOfficerAnalytics {
  analytics: OfficerAnalytics | null
  loading: boolean
  error: string | null
  reload: () => void
}

// Loads the college-scoped officer analytics from the backend. The college is
// derived server-side from the verified session, so this hook never sends one.
export function useOfficerAnalytics(enabled = true): UseOfficerAnalytics {
  const { session } = useAuth()
  const accessToken = session?.access_token ?? null

  const [analytics, setAnalytics] = useState<OfficerAnalytics | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    if (!accessToken || !enabled) {
      setAnalytics(null)
      setLoading(false)
      setError(null)
      return
    }
    let active = true
    setLoading(true)
    setError(null)
    getOfficerAnalytics(accessToken)
      .then(data => {
        if (active) setAnalytics(data)
      })
      .catch(err => {
        if (!active) return
        setAnalytics(null)
        if (err instanceof ApiError) {
          setError(
            err.status === 401
              ? 'Your session has expired. Please sign in again.'
              : err.message,
          )
        } else {
          setError('Could not load placement analytics.')
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [accessToken, enabled, nonce])

  const reload = useCallback(() => setNonce(n => n + 1), [])

  return { analytics, loading, error, reload }
}
