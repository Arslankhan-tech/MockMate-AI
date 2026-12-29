import { useState, useEffect } from 'react'
import { AlertTriangle, Search, RefreshCw, Eye, Users, X } from 'lucide-react'
import { Card, Button, Input, Badge, SelectField } from '../components/ui'
import { useAuth } from '../lib/auth'
import { listAdminUsers, getAdminUserDetails, listAdminColleges, type AdminUser, type AdminUserDetails, type AdminCollege } from '../lib/adminApi'

export default function AdminUsers() {
  const { session } = useAuth()
  const token = session?.access_token ?? null
  const [users, setUsers] = useState<AdminUser[]>([])
  const [colleges, setColleges] = useState<AdminCollege[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState('all')
  const [collegeFilter, setCollegeFilter] = useState('all')
  const [details, setDetails] = useState<AdminUserDetails | null>(null)
  const [detailsLoading, setDetailsLoading] = useState(false)
  const [detailsError, setDetailsError] = useState<string | null>(null)

  const loadData = async () => {
    if (!token) return
    setLoading(true)
    setError(null)
    try {
      const [usersData, collegesData] = await Promise.all([
        listAdminUsers(token, {
          role: roleFilter === 'all' ? undefined : roleFilter,
          collegeId: collegeFilter === 'all' ? undefined : collegeFilter,
          search: search.trim() || undefined,
          limit: 500,
        }),
        listAdminColleges(token),
      ])
      setUsers(usersData)
      setColleges(collegesData)
    } catch (err: unknown) {
      console.error('[AdminUsers] load failed:', err)
      setError('Failed to load users.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!token) return
    loadData()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, roleFilter, collegeFilter])

  const handleSearch = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    loadData()
  }

  const openDetails = async (user: AdminUser) => {
    if (!token) return
    setDetailsLoading(true)
    setDetailsError(null)
    try {
      const data = await getAdminUserDetails(token, user.id)
      setDetails(data)
    } catch (err: unknown) {
      console.error('[AdminUsers] details failed:', err)
      setDetailsError('Could not load user details.')
    } finally {
      setDetailsLoading(false)
    }
  }

  const roleBadge = (role: string) => {
    const map: Record<string, 'default' | 'info' | 'success'> = { student: 'info', 'placement-officer': 'default', super_admin: 'success' }
    return <Badge variant={map[role] ?? 'default'}>{role}</Badge>
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <h1 className="text-2xl font-black text-[var(--text-primary)]">User Directory</h1>
            <Badge variant="info">Live</Badge>
          </div>
          <p className="text-sm text-[var(--text-secondary)]">Students and placement officers across the institution.</p>
        </div>
        <Button variant="secondary" size="sm" onClick={loadData} disabled={loading}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
        </Button>
      </div>

      <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-3">
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name, email, branch, roll"
          leftIcon={<Search size={14} />}
          className="flex-1"
        />
        <SelectField options={['all', 'student', 'placement-officer', 'super_admin']} value={roleFilter} onChange={setRoleFilter} />
        <SelectField options={['all', ...colleges.map(c => c.id)]} value={collegeFilter} onChange={setCollegeFilter} />
        <Button type="submit" size="sm">Search</Button>
      </form>

      {error && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-sm flex items-center gap-2">
          <AlertTriangle size={16} />{error}
        </div>
      )}

      {loading && users.length === 0 ? (
        <div className="py-16 text-center text-sm text-[var(--text-secondary)]">Loading users...</div>
      ) : users.length === 0 ? (
        <Card className="p-10 text-center">
          <Users size={32} className="mx-auto mb-3 text-[var(--text-muted)]" />
          <h3 className="text-lg font-bold text-[var(--text-primary)] mb-1">No users match this filter</h3>
          <p className="text-sm text-[var(--text-secondary)]">Try widening the search or clearing filters.</p>
        </Card>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[var(--border)]">
          <table className="w-full text-sm">
            <thead className="bg-[var(--surface)] text-[var(--text-muted)] uppercase text-[11px] tracking-wider">
              <tr>
                <th className="text-left px-4 py-3">User</th><th className="text-left px-4 py-3">Role</th><th className="text-left px-4 py-3">College</th><th className="text-left px-4 py-3">Verification</th><th className="text-right px-4 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {users.map((user) => (
                <tr key={user.id} className="hover:bg-[var(--accent-soft)]/30 cursor-pointer" onClick={() => openDetails(user)}>
                  <td className="px-4 py-3"><div className="font-semibold text-[var(--text-primary)]">{user.full_name}</div><div className="text-xs text-[var(--text-muted)]">{user.email}</div></td>
                  <td className="px-4 py-3">{roleBadge(user.role)}</td>
                  <td className="px-4 py-3 text-xs text-[var(--text-secondary)]">{user.collegeName ?? 'Unassigned'}</td>
                  <td className="px-4 py-3 text-xs text-[var(--text-muted)]">{user.college_verification_status ?? user.approval_status ?? '—'}</td>
                  <td className="px-4 py-3 text-right"><Eye size={16} className="text-[var(--text-muted)]" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {detailsLoading && (
        <div className="py-8 text-center text-sm text-[var(--text-secondary)]">Loading profile...</div>
      )}

      {detailsError && (
        <Card className="p-6 text-center">
          <AlertTriangle size={24} className="mx-auto mb-2 text-red-500" />
          <p className="text-sm text-red-500">{detailsError}</p>
        </Card>
      )}

      {/* Details Drawer */}
      {details && (
        <Card className="p-6 relative">
          <button onClick={() => setDetails(null)} className="absolute top-4 right-4 text-[var(--text-muted)] hover:text-[var(--text-primary)]"><X size={18} /></button>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-bold">{details.full_name}</h2>
            {roleBadge(details.role)}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div><p className="text-xs text-[var(--text-muted)]">Email</p><p>{details.email}</p></div>
            <div><p className="text-xs text-[var(--text-muted)]">Phone</p><p>{details.phone ?? '—'}</p></div>
            <div><p className="text-xs text-[var(--text-muted)]">College</p><p>{details.collegeName ?? 'Unassigned'}</p></div>
            <div><p className="text-xs text-[var(--text-muted)]">Roll / Branch</p><p>{details.roll_number ?? '—'} • {details.branch ?? '—'}</p></div>
            <div><p className="text-xs text-[var(--text-muted)]">Grad Year</p><p>{details.grad_year ?? '—'}</p></div>
            <div><p className="text-xs text-[var(--text-muted)]">Verification</p><p className="capitalize">{details.college_verification_status ?? '—'}</p></div>
            {details.college_verification_reason && (
              <div className="sm:col-span-2"><p className="text-xs text-[var(--text-muted)]">Verification Reason</p><p>{details.college_verification_reason}</p></div>
            )}
          </div>
        </Card>
      )}
    </div>
  )
}
