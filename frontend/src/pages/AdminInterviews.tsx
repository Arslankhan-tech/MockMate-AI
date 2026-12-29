import { useState, useEffect } from 'react'
import { AlertTriangle, RefreshCw, Eye, MessageSquare, X } from 'lucide-react'
import { Card, Button, Badge, SelectField } from '../components/ui'
import { useAuth } from '../lib/auth'
import { listAdminInterviews, getAdminInterviewDetails, type AdminInterviewListItem, type AdminInterviewDetails } from '../lib/adminApi'

export default function AdminInterviews() {
  const { session } = useAuth()
  const token = session?.access_token ?? null
  const [sessions, setSessions] = useState<AdminInterviewListItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState('all')
  const [details, setDetails] = useState<AdminInterviewDetails | null>(null)
  const [detailsLoading, setDetailsLoading] = useState(false)

  const loadData = async () => {
    if (!token) return
    setLoading(true)
    setError(null)
    try {
      const data = await listAdminInterviews(token, {
        status: statusFilter === 'all' ? undefined : statusFilter,
        interviewType: typeFilter === 'all' ? undefined : typeFilter,
        limit: 500,
      })
      setSessions(data)
    } catch (err: unknown) {
      console.error('[AdminInterviews] load failed:', err)
      setError('Failed to load interviews.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!token) return
    loadData()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, statusFilter, typeFilter])

  const openDetails = async (interview: AdminInterviewListItem) => {
    if (!token) return
    setDetailsLoading(true)
    try {
      const data = await getAdminInterviewDetails(token, interview.id)
      setDetails(data)
    } catch (err: unknown) {
      console.error('[AdminInterviews] details failed:', err)
      alert('Could not load interview details.')
    } finally {
      setDetailsLoading(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <h1 className="text-2xl font-black text-[var(--text-primary)]">Interview Sessions</h1>
            <Badge variant="info">Live</Badge>
          </div>
          <p className="text-sm text-[var(--text-secondary)]">Review session outcomes without exposing candidate answers.</p>
        </div>
        <Button variant="secondary" size="sm" onClick={loadData} disabled={loading}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
        </Button>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <SelectField options={['all', 'in_progress', 'completed', 'abandoned']} value={statusFilter} onChange={setStatusFilter} />
        <SelectField options={['all', 'technical', 'hr', 'behavioral', 'coding']} value={typeFilter} onChange={setTypeFilter} />
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-sm flex items-center gap-2">
          <AlertTriangle size={16} />{error}
        </div>
      )}

      {loading && sessions.length === 0 ? (
        <div className="py-16 text-center text-sm text-[var(--text-secondary)]">Loading interviews...</div>
      ) : sessions.length === 0 ? (
        <Card className="p-10 text-center">
          <MessageSquare size={32} className="mx-auto mb-3 text-[var(--text-muted)]" />
          <h3 className="text-lg font-bold text-[var(--text-primary)] mb-1">No interviews recorded</h3>
          <p className="text-sm text-[var(--text-secondary)]">Interviews will appear here once students complete sessions.</p>
        </Card>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[var(--border)]">
          <table className="w-full text-sm">
            <thead className="bg-[var(--surface)] text-[var(--text-muted)] uppercase text-[11px] tracking-wider">
              <tr><th className="text-left px-4 py-3">Student</th><th className="text-left px-4 py-3">Type / Difficulty</th><th className="text-left px-4 py-3">Status</th><th className="text-left px-4 py-3">Started</th><th className="text-right px-4 py-3"></th></tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {sessions.map((s) => (
                <tr key={s.id} className="hover:bg-[var(--accent-soft)]/30 cursor-pointer" onClick={() => openDetails(s)}>
                  <td className="px-4 py-3"><div className="font-semibold text-[var(--text-primary)]">{s.studentName}</div><div className="text-xs text-[var(--text-muted)]">{s.studentEmail ?? s.student_id.slice(0, 8)}</div></td>
                  <td className="px-4 py-3"><div>{s.interview_type}</div><div className="text-xs text-[var(--text-muted)]">{s.difficulty ?? '—'}</div></td>
                  <td className="px-4 py-3"><Badge variant={s.status === 'completed' ? 'success' : s.status === 'in_progress' ? 'info' : 'default'}>{s.status}</Badge></td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">{new Date(s.started_at).toLocaleString()}</td>
                  <td className="px-4 py-3 text-right"><Eye size={16} className="text-[var(--text-muted)]" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {detailsLoading && <div className="py-8 text-center text-sm text-[var(--text-secondary)]">Loading interview...</div>}

      {details && (
        <Card className="p-6 relative">
          <button onClick={() => setDetails(null)} className="absolute top-4 right-4 text-[var(--text-muted)] hover:text-[var(--text-primary)]"><X size={18} /></button>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-bold">Interview • {details.session.interview_type}</h2>
            <Badge variant={details.session.status === 'completed' ? 'success' : 'default'}>{details.session.status}</Badge>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div><p className="text-xs text-[var(--text-muted)]">Student</p><p>{details.session.studentName ?? details.session.student_id.slice(0, 8)}</p></div>
            <div><p className="text-xs text-[var(--text-muted)]">Overall Score</p><p>{details.session.overall_score ?? '—'}</p></div>
            <div><p className="text-xs text-[var(--text-muted)]">Target Role</p><p>{details.session.target_role ?? '—'}</p></div>
            <div><p className="text-xs text-[var(--text-muted)]">Experience</p><p>{details.session.experience ?? '—'}</p></div>
          </div>
          <div className="mt-4 pt-4 border-t border-[var(--border)]">
            <p className="text-xs font-semibold text-[var(--text-muted)] mb-2">Turns</p>
            {details.turns.length === 0 ? <p className="text-xs text-[var(--text-secondary)]">No turns recorded.</p> : (
              <div className="space-y-2">
                {details.turns.map((turn) => (
                  <div key={turn.question_index} className="text-xs border border-[var(--border)] rounded-lg p-3">
                    <div className="font-semibold text-[var(--text-primary)]">Q{turn.question_index + 1}. {turn.question_text}</div>
                    <div className="text-[var(--text-muted)] mt-1">{turn.question_difficulty ?? '—'} • {turn.question_topic ?? '—'} • source: {turn.question_source ?? 'static'}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  )
}
