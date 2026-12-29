import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../lib/auth'
import {
  clearNotifications,
  deleteNotification,
  getUnreadCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type AppNotification,
} from '../lib/notifications'

// Notification feed for the signed-in user.
//
// The feed is fetched once on mount and then refreshed on demand (bell open,
// explicit reload) — there is no polling loop, so a quiet account makes no
// repeated requests. Unread state is optimistic: the badge drops immediately
// and is restored if the API rejects the update.

const FEED_LIMIT = 30

export interface UseNotifications {
  items: AppNotification[]
  unread: number
  loading: boolean
  error: string | null
  loaded: boolean
  refresh: () => Promise<void>
  markRead: (id: string) => Promise<void>
  markAllRead: () => Promise<void>
  remove: (id: string) => Promise<void>
  clearAll: () => Promise<void>
}

export function useNotifications(enabled = true): UseNotifications {
  const { session, configured } = useAuth()
  const token = session?.access_token ?? null

  const [items, setItems] = useState<AppNotification[]>([])
  const [unread, setUnread] = useState(0)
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
      setUnread(0)
      setLoaded(true)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const [feed, count] = await Promise.all([
        listNotifications(token, { limit: FEED_LIMIT }),
        getUnreadCount(token),
      ])
      if (!mounted.current) return
      setItems(feed)
      setUnread(count.unread)
    } catch {
      if (!mounted.current) return
      setError('Could not load your notifications.')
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

  const markRead = useCallback(
    async (id: string) => {
      if (!token) return
      const target = items.find((item) => item.id === id)
      if (!target || target.read) return

      setItems((current) =>
        current.map((item) =>
          item.id === id ? { ...item, read: true, readAt: new Date().toISOString() } : item,
        ),
      )
      setUnread((current) => Math.max(0, current - 1))

      try {
        await markNotificationRead(token, id)
      } catch {
        // Roll back the optimistic update so the badge stays truthful.
        if (!mounted.current) return
        setItems((current) =>
          current.map((item) => (item.id === id ? { ...item, read: false, readAt: null } : item)),
        )
        setUnread((current) => current + 1)
      }
    },
    [items, token],
  )

  const markAllRead = useCallback(async () => {
    if (!token) return
    const previous = items
    const previousUnread = unread
    setItems((current) =>
      current.map((item) =>
        item.read ? item : { ...item, read: true, readAt: new Date().toISOString() },
      ),
    )
    setUnread(0)
    try {
      await markAllNotificationsRead(token)
    } catch {
      if (!mounted.current) return
      setItems(previous)
      setUnread(previousUnread)
    }
  }, [items, token, unread])

  const remove = useCallback(
    async (id: string) => {
      if (!token) return
      const previous = items
      const target = items.find((item) => item.id === id)
      setItems((current) => current.filter((item) => item.id !== id))
      if (target && !target.read) setUnread((current) => Math.max(0, current - 1))
      try {
        await deleteNotification(token, id)
      } catch {
        if (!mounted.current) return
        setItems(previous)
        if (target && !target.read) setUnread((current) => current + 1)
      }
    },
    [items, token],
  )

  const clearAll = useCallback(async () => {
    if (!token) return
    const previous = items
    const previousUnread = unread
    setItems([])
    setUnread(0)
    try {
      await clearNotifications(token)
    } catch {
      if (!mounted.current) return
      setItems(previous)
      setUnread(previousUnread)
    }
  }, [items, token, unread])

  return {
    items,
    unread,
    loading,
    error,
    loaded,
    refresh,
    markRead,
    markAllRead,
    remove,
    clearAll,
  }
}
