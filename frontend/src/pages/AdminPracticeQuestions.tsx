import { useState, useEffect } from 'react'
import { AlertTriangle, Search, RefreshCw, Eye, BookOpen, X } from 'lucide-react'
import { Card, Button, Input, Badge, SelectField } from '../components/ui'
import { useAuth } from '../lib/auth'
import { listAdminPracticeQuestions, getAdminPracticeQuestion, type AdminPracticeQuestion } from '../lib/adminApi'

export default function AdminPracticeQuestions() {
  const { session } = useAuth()
  const token = session?.access_token ?? null
  const [questions, setQuestions] = useState<AdminPracticeQuestion[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [kindFilter, setKindFilter] = useState('all')
  const [activeFilter, setActiveFilter] = useState('all')
  const [difficultyFilter, setDifficultyFilter] = useState('all')
  const [details, setDetails] = useState<AdminPracticeQuestion | null>(null)
  const [detailsLoading, setDetailsLoading] = useState(false)

  const loadData = async () => {
    if (!token) return
    setLoading(true)
    setError(null)
    try {
      const data = await listAdminPracticeQuestions(token, {
        kind: kindFilter === 'all' ? undefined : kindFilter,
        isActive: activeFilter === 'all' ? undefined : activeFilter === 'active',
        difficulty: difficultyFilter === 'all' ? undefined : difficultyFilter,
        search: search.trim() || undefined,
        limit: 500,
      })
      setQuestions(data)
    } catch (err: unknown) {
      console.error('[AdminPracticeQuestions] load failed:', err)
      setError('Failed to load practice questions.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!token) return
    loadData()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, kindFilter, activeFilter, difficultyFilter])

  const handleSearch = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    loadData()
  }

  const openDetails = async (question: AdminPracticeQuestion) => {
    if (!token) return
    setDetailsLoading(true)
    try {
      const data = await getAdminPracticeQuestion(token, question.id)
      setDetails(data)
    } catch (err: unknown) {
      console.error('[AdminPracticeQuestions] details failed:', err)
      setDetails(null)
      alert('Could not load question details.')
    } finally {
      setDetailsLoading(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <h1 className="text-2xl font-black text-[var(--text-primary)]">Practice Question Bank</h1>
            <Badge variant="info">Live</Badge>
          </div>
          <p className="text-sm text-[var(--text-secondary)]">Read-only view of the built-in and AI-generated question bank.</p>
        </div>
        <Button variant="secondary" size="sm" onClick={loadData} disabled={loading}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
        </Button>
      </div>

      <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-3">
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search prompt, category, topic"
          leftIcon={<Search size={14} />}
          className="flex-1"
        />
        <SelectField options={['all', 'branch_mcq', 'aptitude']} value={kindFilter} onChange={setKindFilter} />
        <SelectField options={['all', 'easy', 'medium', 'hard']} value={difficultyFilter} onChange={setDifficultyFilter} />
        <SelectField options={['all', 'active', 'inactive']} value={activeFilter} onChange={setActiveFilter} />
        <Button type="submit" size="sm">Search</Button>
      </form>

      {error && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-sm flex items-center gap-2">
          <AlertTriangle size={16} />{error}
        </div>
      )}

      {loading && questions.length === 0 ? (
        <div className="py-16 text-center text-sm text-[var(--text-secondary)]">Loading questions...</div>
      ) : questions.length === 0 ? (
        <Card className="p-10 text-center">
          <BookOpen size={32} className="mx-auto mb-3 text-[var(--text-muted)]" />
          <h3 className="text-lg font-bold text-[var(--text-primary)] mb-1">No questions match</h3>
          <p className="text-sm text-[var(--text-secondary)]">Try clearing filters or search.</p>
        </Card>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[var(--border)]">
          <table className="w-full text-sm">
            <thead className="bg-[var(--surface)] text-[var(--text-muted)] uppercase text-[11px] tracking-wider">
              <tr><th className="text-left px-4 py-3">Kind</th><th className="text-left px-4 py-3">Category / Topic</th><th className="text-left px-4 py-3">Difficulty</th><th className="text-left px-4 py-3">Status</th><th className="text-right px-4 py-3"></th></tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {questions.map((q) => (
                <tr key={q.id} className="hover:bg-[var(--accent-soft)]/30 cursor-pointer" onClick={() => openDetails(q)}>
                  <td className="px-4 py-3"><Badge variant={q.kind === 'branch_mcq' ? 'info' : 'default'}>{q.kind}</Badge></td>
                  <td className="px-4 py-3"><div className="font-semibold text-[var(--text-primary)]">{q.category}</div><div className="text-xs text-[var(--text-muted)]">{q.topic}</div></td>
                  <td className="px-4 py-3 capitalize text-xs text-[var(--text-secondary)]">{q.difficulty}</td>
                  <td className="px-4 py-3"><Badge variant={q.is_active ? 'success' : 'default'}>{q.is_active ? 'Active' : 'Inactive'}</Badge><div className="text-[10px] text-[var(--text-muted)] mt-1">Source: {q.source}</div></td>
                  <td className="px-4 py-3 text-right"><Eye size={16} className="text-[var(--text-muted)]" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {detailsLoading && <div className="py-8 text-center text-sm text-[var(--text-secondary)]">Loading question...</div>}

      {details && (
        <Card className="p-6 relative">
          <button onClick={() => setDetails(null)} className="absolute top-4 right-4 text-[var(--text-muted)] hover:text-[var(--text-primary)]"><X size={18} /></button>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-bold">{details.kind === 'branch_mcq' ? `Branch MCQ • ${details.branch?.toUpperCase() ?? 'CSE'}` : 'Aptitude'}</h2>
            <Badge variant={details.is_active ? 'success' : 'default'}>{details.is_active ? 'Active' : 'Inactive'}</Badge>
          </div>
          <p className="text-sm text-[var(--text-primary)] mb-4 whitespace-pre-wrap">{details.prompt}</p>
          <ol className="space-y-2 text-sm">
            {details.options.map((option, idx) => (
              <li key={idx} className={`p-3 rounded-lg border ${idx === details.correct_index ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600' : 'border-[var(--border)] text-[var(--text-secondary)]'}`}>
                <span className="font-mono mr-2">{String.fromCharCode(65 + idx)}.</span>{option}
              </li>
            ))}
          </ol>
          <div className="mt-4 pt-4 border-t border-[var(--border)]">
            <p className="text-xs font-semibold text-[var(--text-muted)] mb-1">Explanation</p>
            <p className="text-sm text-[var(--text-secondary)]">{details.explanation}</p>
          </div>
        </Card>
      )}
    </div>
  )
}
