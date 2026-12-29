import { useEffect, useRef, useState } from 'react'
import {
  Bell, CheckCheck, Trash2, X, Briefcase, Mic, Map, FileText, UserCircle, Info,
} from 'lucide-react'
import { useNotifications } from '../hooks/useNotifications'
import { notificationTarget, type AppNotification } from '../lib/notifications'

// In-app notification bell.
//
// The panel is a real menu: Escape closes it, focus returns to the trigger, and
// each row is a button that marks itself read before navigating. Nothing here
// decides authorization — the destination page re-checks the session.

interface NotificationBellProps {
  onNavigate: (page: string, param?: string) => void
}

const TYPE_ICON = {
  application_submitted: Briefcase,
  application_status_changed: Briefcase,
  job_published: Briefcase,
  interview_completed: Mic,
  roadmap_generated: Map,
  practice_completed: FileText,
  account_event: UserCircle,
} as const

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime()
  if (!Number.isFinite(then)) return ''
  const diff = Date.now() - then
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

function itemIcon(item: AppNotification) {
  const Icon = TYPE_ICON[item.type] ?? Info
  return Icon
}

export default function NotificationBell({ onNavigate }: NotificationBellProps) {
  const [open, setOpen] = useState(false)
  const { items, unread, loading, error, loaded, markRead, markAllRead, remove, clearAll, refresh } =
    useNotifications()

  const containerRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  // Close on outside click and on Escape, restoring focus to the trigger.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const handleOpen = () => {
    const next = !open
    setOpen(next)
    if (next) void refresh()
  }

  const handleItem = (item: AppNotification) => {
    if (!item.read) void markRead(item.id)
    const target = notificationTarget(item.link)
    if (target) {
      onNavigate(target.page, target.param)
      setOpen(false)
    }
  }

  const badge = unread > 99 ? '99+' : String(unread)

  return (
    <div className="relative" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        onClick={handleOpen}
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-haspopup="menu"
        aria-expanded={open}
        className="relative w-8 h-8 rounded-[var(--radius-sm)] flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-from)] transition-all-smooth focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-from)]/40"
      >
        <Bell size={16} aria-hidden="true" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center">
            {badge}
          </span>
        )}
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Notifications"
          className="absolute right-0 mt-2 w-[min(360px,calc(100vw-2rem))] max-h-[420px] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-raised)] shadow-[var(--shadow-lg)] z-50 flex flex-col"
        >
          <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--border)]">
            <p className="text-sm font-bold text-[var(--text-primary)]">Notifications</p>
            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                onClick={() => void markAllRead()}
                disabled={unread === 0}
                className="p-1.5 rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-from)] disabled:opacity-40 disabled:cursor-not-allowed"
                aria-label="Mark all as read"
                title="Mark all as read"
              >
                <CheckCheck size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => void clearAll()}
                disabled={items.length === 0}
                className="p-1.5 rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:bg-red-500/10 hover:text-red-500 disabled:opacity-40 disabled:cursor-not-allowed"
                aria-label="Clear all notifications"
                title="Clear all"
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  triggerRef.current?.focus()
                }}
                className="p-1.5 rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-from)]"
                aria-label="Close notifications"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {loading && !loaded ? (
              <p className="px-4 py-6 text-xs text-[var(--text-muted)]">Loading notifications…</p>
            ) : error ? (
              <div className="px-4 py-6">
                <p className="text-xs text-red-500">{error}</p>
                <button
                  type="button"
                  onClick={() => void refresh()}
                  className="mt-2 text-xs font-semibold text-[var(--accent-from)] hover:underline"
                >
                  Retry
                </button>
              </div>
            ) : items.length === 0 ? (
              <p className="px-4 py-6 text-xs text-[var(--text-muted)]">
                Nothing yet. Application updates, interviews and drive announcements appear here.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border)]">
                {items.map((item) => {
                  const Icon = itemIcon(item)
                  return (
                    <li key={item.id}>
                      <div className="flex items-start gap-2">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleItem(item)}
                          className={`flex-1 text-left px-4 py-3 hover:bg-[var(--accent-soft)] transition-all-smooth focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-from)]/40 ${item.read ? '' : 'bg-[var(--accent-soft)]/40'}`}
                        >
                          <div className="flex items-start gap-2">
                            <Icon
                              size={14}
                              className="mt-0.5 flex-shrink-0 text-[var(--accent-from)]"
                              aria-hidden="true"
                            />
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                {item.title}
                              </p>
                              {item.body && (
                                <p className="text-[11px] text-[var(--text-secondary)] mt-0.5 line-clamp-2">
                                  {item.body}
                                </p>
                              )}
                              <p className="text-[10px] text-[var(--text-muted)] mt-1">
                                {relativeTime(item.createdAt)}
                                {item.read ? '' : ' · Unread'}
                              </p>
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => void remove(item.id)}
                          className="mt-3 mr-2 p-1 rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:bg-red-500/10 hover:text-red-500"
                          aria-label={`Delete notification: ${item.title}`}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
