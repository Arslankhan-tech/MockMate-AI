import type { Request, Response } from 'express'
import { sendDbError, sendError } from '../utils/http.js'
import {
  clearNotifications,
  countUnread,
  deleteNotification,
  listNotifications,
  mapNotificationRow,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationRow,
} from '../services/notifications.service.js'

function routeParam(req: Request, name: string): string {
  const raw = req.params[name]
  return typeof raw === 'string' ? raw : ''
}

function parseLimit(req: Request): number | undefined {
  const raw = req.query.limit
  const value = typeof raw === 'string' ? Number(raw) : NaN
  if (!Number.isFinite(value) || value <= 0) return undefined
  return Math.min(Math.floor(value), 100)
}

function parseUnread(req: Request): boolean {
  const raw = req.query.unread
  return raw === 'true' || raw === '1'
}

// GET /api/notifications — the caller's own notifications, newest first.
export async function listNotificationsHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const { data, error } = await listNotifications(client, auth.userId, {
    limit: parseLimit(req),
    unreadOnly: parseUnread(req),
  })
  if (error) {
    sendDbError(res, 500, 'notifications_read_failed', 'Could not load your notifications.', error)
    return
  }

  const rows = (data ?? []) as unknown as NotificationRow[]
  res.status(200).json(rows.map(mapNotificationRow))
}

// GET /api/notifications/unread-count — badge count only.
export async function unreadCountHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const { count, error } = await countUnread(client, auth.userId)
  if (error) {
    sendDbError(res, 500, 'notifications_count_failed', 'Could not count your notifications.', error)
    return
  }

  res.status(200).json({ unread: count ?? 0 })
}

// POST /api/notifications/:id/read — mark one notification read.
export async function markReadHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const id = routeParam(req, 'id')
  if (!id) {
    sendError(res, 400, 'invalid_id', 'A notification id is required.')
    return
  }

  const { data, error } = await markNotificationRead(client, auth.userId, id)
  if (error) {
    sendDbError(res, 500, 'notification_update_failed', 'Could not update the notification.', error)
    return
  }
  if (!data) {
    // Either it does not exist, is not the caller's, or was already read.
    // Look it up so "already read" is not reported as a 404.
    const existing = await listNotifications(client, auth.userId, { limit: 100 })
    const rows = (existing.data ?? []) as unknown as NotificationRow[]
    const match = rows.find((row) => row.id === id)
    if (!match) {
      sendError(res, 404, 'notification_not_found', 'Notification not found.')
      return
    }
    res.status(200).json(mapNotificationRow(match))
    return
  }

  res.status(200).json(mapNotificationRow(data as unknown as NotificationRow))
}

// POST /api/notifications/read-all — mark every unread notification read.
export async function markAllReadHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const { data, error } = await markAllNotificationsRead(client, auth.userId)
  if (error) {
    sendDbError(res, 500, 'notifications_update_failed', 'Could not update your notifications.', error)
    return
  }

  const updated = Array.isArray(data) ? data.length : 0
  res.status(200).json({ updated })
}

// DELETE /api/notifications/:id — remove one notification from the feed.
export async function deleteNotificationHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const id = routeParam(req, 'id')
  if (!id) {
    sendError(res, 400, 'invalid_id', 'A notification id is required.')
    return
  }

  const { data, error } = await deleteNotification(client, auth.userId, id)
  if (error) {
    sendDbError(res, 500, 'notification_delete_failed', 'Could not delete the notification.', error)
    return
  }
  if (!data) {
    sendError(res, 404, 'notification_not_found', 'Notification not found.')
    return
  }

  res.status(204).end()
}

// DELETE /api/notifications — clear the caller's notification feed.
export async function clearNotificationsHandler(req: Request, res: Response): Promise<void> {
  const auth = req.auth
  const client = req.supabase
  if (!auth || !client) {
    sendError(res, 401, 'not_authenticated', 'Authentication is required.')
    return
  }

  const { data, error } = await clearNotifications(client, auth.userId)
  if (error) {
    sendDbError(res, 500, 'notifications_delete_failed', 'Could not clear your notifications.', error)
    return
  }

  const deleted = Array.isArray(data) ? data.length : 0
  res.status(200).json({ deleted })
}
