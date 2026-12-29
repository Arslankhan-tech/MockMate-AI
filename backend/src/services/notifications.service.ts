import type { Request } from 'express'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getServiceWriteClient } from '../utils/serviceWriteClient.js'

// In-app notifications.
//
// A notification is a short, non-sensitive record owned by exactly one user.
// Payloads carry ids and display labels only — never tokens, never another
// user's email address, never resume text or interview transcripts.
//
// Writes go through the service-role client because `notifications` has no
// insert policy for `authenticated` (a user must not be able to fabricate a
// notification for someone else). Reads and read-state updates use the
// caller's own token-scoped client so RLS applies.

export const NOTIFICATION_TYPES = [
  'application_submitted',
  'application_status_changed',
  'job_published',
  'interview_completed',
  'roadmap_generated',
  'practice_completed',
  'account_event',
] as const

export type NotificationType = (typeof NOTIFICATION_TYPES)[number]

export const NOTIFICATION_COLUMNS =
  'id, user_id, type, title, body, payload, link, read_at, created_at'

export interface NotificationRow {
  id: string
  user_id: string
  type: string
  title: string
  body: string
  payload: Record<string, unknown> | null
  link: string | null
  read_at: string | null
  created_at: string
}

export interface NotificationResponse {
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

const MAX_TITLE = 160
const MAX_BODY = 500
const MAX_LINK = 200
const MAX_PAYLOAD_BYTES = 2_048
const LIST_LIMIT_DEFAULT = 30
const LIST_LIMIT_MAX = 100

function isNotificationType(value: string): value is NotificationType {
  return (NOTIFICATION_TYPES as readonly string[]).includes(value)
}

export function mapNotificationRow(row: NotificationRow): NotificationResponse {
  const type = isNotificationType(row.type) ? row.type : 'account_event'
  return {
    id: row.id,
    type,
    title: row.title,
    body: row.body ?? '',
    payload:
      row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? row.payload
        : {},
    link: row.link ?? null,
    read: row.read_at !== null,
    readAt: row.read_at,
    createdAt: row.created_at,
  }
}

// Truncate rather than reject: a notification is best-effort metadata and
// must never fail the action that produced it.
function clamp(value: string, max: number): string {
  const trimmed = value.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

function sanitizePayload(payload: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!payload) return {}
  const safe: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) {
    if (value === null || value === undefined) continue
    if (typeof value === 'string') {
      safe[key] = clamp(value, 120)
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      safe[key] = value
    }
    // Objects and arrays are dropped: a notification payload is a flat bag of
    // ids and labels, never a nested document.
  }
  const encoded = JSON.stringify(safe)
  if (encoded.length > MAX_PAYLOAD_BYTES) return {}
  return safe
}

export interface NotificationInput {
  userId: string
  type: NotificationType
  title: string
  body?: string
  payload?: Record<string, unknown>
  link?: string | null
}

// Insert one notification using a service-role client. Returns the row, or an
// error the caller is expected to ignore (notifications are not critical path).
export async function insertNotification(
  writer: SupabaseClient,
  input: NotificationInput,
): Promise<{ data: NotificationRow | null; error: unknown }> {
  if (!input.userId) {
    return { data: null, error: new Error('missing recipient') }
  }
  const { data, error } = await writer
    .from('notifications')
    .insert({
      user_id: input.userId,
      type: input.type,
      title: clamp(input.title, MAX_TITLE) || 'Notification',
      body: clamp(input.body ?? '', MAX_BODY),
      payload: sanitizePayload(input.payload),
      link: input.link ? clamp(input.link, MAX_LINK) : null,
    })
    .select(NOTIFICATION_COLUMNS)
    .maybeSingle()

  return { data: (data as unknown as NotificationRow) ?? null, error }
}

// Fire-and-forget helper for controllers: resolves the service-role client and
// swallows every failure so a notification problem can never break the primary
// action (applying to a job must not fail because a bell did not ring).
export async function notify(req: Request, input: NotificationInput): Promise<void> {
  try {
    const writer = getServiceWriteClient(req)
    if (!writer) return
    await insertNotification(writer, input)
  } catch {
    // Intentionally ignored — see the comment above.
  }
}

// Fan out one notification to many recipients in a single insert. Used for
// job-published events where every eligible student should be told once.
export async function notifyMany(
  req: Request,
  userIds: string[],
  input: Omit<NotificationInput, 'userId'>,
): Promise<void> {
  const unique = Array.from(new Set(userIds.filter((id) => typeof id === 'string' && id.length > 0)))
  if (unique.length === 0) return
  try {
    const writer = getServiceWriteClient(req)
    if (!writer) return
    const rows = unique.map((userId) => ({
      user_id: userId,
      type: input.type,
      title: clamp(input.title, MAX_TITLE) || 'Notification',
      body: clamp(input.body ?? '', MAX_BODY),
      payload: sanitizePayload(input.payload),
      link: input.link ? clamp(input.link, MAX_LINK) : null,
    }))
    await writer.from('notifications').insert(rows)
  } catch {
    // Intentionally ignored.
  }
}

export async function listNotifications(
  client: SupabaseClient,
  userId: string,
  options: { limit?: number; unreadOnly?: boolean } = {},
) {
  const limit = Math.min(
    Math.max(options.limit ?? LIST_LIMIT_DEFAULT, 1),
    LIST_LIMIT_MAX,
  )
  let query = client
    .from('notifications')
    .select(NOTIFICATION_COLUMNS)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit)

  if (options.unreadOnly) {
    query = query.is('read_at', null)
  }

  return query
}

export async function countUnread(client: SupabaseClient, userId: string) {
  return client
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .is('read_at', null)
}

// Mark a single notification read. `.eq('user_id', userId)` plus RLS means a
// user can only ever touch their own rows.
export async function markNotificationRead(
  client: SupabaseClient,
  userId: string,
  notificationId: string,
) {
  return client
    .from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('id', notificationId)
    .eq('user_id', userId)
    .is('read_at', null)
    .select(NOTIFICATION_COLUMNS)
    .maybeSingle()
}

export async function markAllNotificationsRead(client: SupabaseClient, userId: string) {
  return client
    .from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('user_id', userId)
    .is('read_at', null)
    .select('id')
}

export async function deleteNotification(
  client: SupabaseClient,
  userId: string,
  notificationId: string,
) {
  return client
    .from('notifications')
    .delete()
    .eq('id', notificationId)
    .eq('user_id', userId)
    .select('id')
    .maybeSingle()
}

export async function clearNotifications(client: SupabaseClient, userId: string) {
  return client.from('notifications').delete().eq('user_id', userId).select('id')
}
