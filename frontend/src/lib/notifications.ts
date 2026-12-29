// Typed client for the authenticated notification feed.
//
//   GET    /api/notifications                -> newest first (limit, unread)
//   GET    /api/notifications/unread-count   -> { unread }
//   POST   /api/notifications/:id/read       -> mark one read
//   POST   /api/notifications/read-all       -> mark every unread read
//   DELETE /api/notifications/:id            -> remove one
//   DELETE /api/notifications                -> clear the feed
//
// The recipient is always the authenticated caller — no user id is ever sent.

import { apiRequest } from './api'

export type NotificationType =
  | 'application_submitted'
  | 'application_status_changed'
  | 'job_published'
  | 'interview_completed'
  | 'roadmap_generated'
  | 'practice_completed'
  | 'account_event'

export interface AppNotification {
  id: string
  type: NotificationType
  title: string
  body: string
  payload: Record<string, unknown>
  link: string | null
  read: boolean
  readAt: string | null
  createdAt: string
}

export function listNotifications(
  accessToken: string,
  options: { limit?: number; unreadOnly?: boolean; signal?: AbortSignal } = {},
): Promise<AppNotification[]> {
  const params = new URLSearchParams()
  if (options.limit) params.set('limit', String(options.limit))
  if (options.unreadOnly) params.set('unread', 'true')
  const query = params.toString()
  return apiRequest<AppNotification[]>(`/api/notifications${query ? `?${query}` : ''}`, {
    accessToken,
    signal: options.signal,
  })
}

export function getUnreadCount(
  accessToken: string,
  signal?: AbortSignal,
): Promise<{ unread: number }> {
  return apiRequest<{ unread: number }>('/api/notifications/unread-count', {
    accessToken,
    signal,
  })
}

export function markNotificationRead(
  accessToken: string,
  id: string,
): Promise<AppNotification> {
  return apiRequest<AppNotification>(`/api/notifications/${encodeURIComponent(id)}/read`, {
    method: 'POST',
    accessToken,
  })
}

export function markAllNotificationsRead(
  accessToken: string,
): Promise<{ updated: number }> {
  return apiRequest<{ updated: number }>('/api/notifications/read-all', {
    method: 'POST',
    accessToken,
  })
}

export function deleteNotification(accessToken: string, id: string): Promise<void> {
  return apiRequest<void>(`/api/notifications/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    accessToken,
  })
}

export function clearNotifications(accessToken: string): Promise<{ deleted: number }> {
  return apiRequest<{ deleted: number }>('/api/notifications', {
    method: 'DELETE',
    accessToken,
  })
}

/** Where a notification's `link` should navigate, mapped to an app page. */
export function notificationTarget(link: string | null): { page: string; param?: string } | null {
  if (!link) return null
  const [page, param] = link.split('/')
  if (!page) return null
  return param ? { page, param } : { page }
}
