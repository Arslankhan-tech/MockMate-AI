import assert from 'node:assert/strict'
import test from 'node:test'
import type { Request, Response } from 'express'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  listApplicationsHandler,
  listOfficerStudentsHandler,
  rejectOfficerStudentHandler,
  verifyOfficerStudentHandler,
} from '../src/controllers/applications.controller.js'
import { officerAnalyticsHandler } from '../src/controllers/analytics.controller.js'

// Placement-officer isolation contract:
//   * every read is filtered by the officer's own college (from auth, not the
//     request), and
//   * another college's student is reported as "not found" so the endpoint
//     cannot be used to probe for profiles outside the officer's scope.

interface Call {
  operation: string
  table?: string
  column?: string
  value?: unknown
  args?: unknown[]
}

function request(options: {
  writer?: SupabaseClient
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
} = {}): Request {
  return {
    auth: {
      userId: 'officer-a',
      email: 'officer.a@example.com',
      role: 'placement-officer',
      collegeId: 'college-a',
      accessToken: 'token',
    },
    supabase: options.writer,
    supabaseWrite: options.writer,
    params: options.params ?? {},
    query: options.query ?? {},
    body: options.body,
  } as unknown as Request
}

function response(): Response & { statusCode: number; payload: unknown } {
  const res = {
    statusCode: 200,
    payload: null as unknown,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.payload = payload
      return this
    },
    send(payload?: unknown) {
      this.payload = payload
      return this
    },
    setHeader() {
      return this
    },
  }
  return res as unknown as Response & { statusCode: number; payload: unknown }
}

function studentRow(collegeId: string) {
  return {
    id: 'student-1',
    email: 'student@example.com',
    full_name: 'Student One',
    phone: null,
    branch: 'CSE',
    grad_year: 2027,
    college_id: collegeId,
    roll_number: 'CS-01',
    college_verification_status: 'pending',
    college_verification_reason: null,
    verified_by: null,
    verified_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
}

function profileClient(options: { student: ReturnType<typeof studentRow> | null }) {
  const calls: Call[] = []
  const chain: Record<string, unknown> = {}
  chain.select = () => chain
  chain.eq = (column: string, value: unknown) => {
    calls.push({ operation: 'eq', column, value })
    return chain
  }
  chain.or = (expression: string) => {
    calls.push({ operation: 'or', value: expression })
    return chain
  }
  chain.order = () => chain
  chain.range = (from: number, to: number) => {
    calls.push({ operation: 'range', args: [from, to] })
    return chain
  }
  chain.maybeSingle = async () => ({ data: options.student, error: null })
  chain.single = async () => ({
    data: options.student ? { ...options.student, college_verification_status: 'verified' } : null,
    error: null,
  })
  // Thenable: `await query` resolves to the list payload for the students route.
  chain.then = (resolve: (value: unknown) => unknown) => {
    resolve({ data: options.student ? [options.student] : [], error: null })
  }
  const client = {
    from(table: string) {
      calls.push({ operation: 'from', table })
      return chain
    },
  } as unknown as SupabaseClient
  return { client, calls }
}

function applicationClient() {
  const calls: Call[] = []
  const chain: Record<string, unknown> = {}
  chain.select = () => chain
  chain.eq = (column: string, value: unknown) => {
    calls.push({ operation: 'eq', column, value })
    return chain
  }
  chain.order = () => chain
  chain.range = (from: number, to: number) => {
    calls.push({ operation: 'range', args: [from, to] })
    return chain
  }
  chain.then = (resolve: (value: unknown) => unknown) => {
    resolve({ data: [], error: null })
  }
  const client = {
    from(table: string) {
      calls.push({ operation: 'from', table })
      return chain
    },
  } as unknown as SupabaseClient
  return { client, calls }
}

test('officer student list is filtered by the auth college', async () => {
  const { client, calls } = profileClient({ student: studentRow('college-a') })
  const res = response()

  await listOfficerStudentsHandler(request({ writer: client }), res)

  assert.equal(res.statusCode, 200)
  assert.ok(
    calls.some(
      (call) => call.operation === 'eq' && call.column === 'college_id' && call.value === 'college-a',
    ),
    'college filter must come from the verified auth context',
  )
})

test('officer student list clamps pagination to a bounded window', async () => {
  const { client, calls } = profileClient({ student: null })
  const res = response()

  await listOfficerStudentsHandler(
    request({ writer: client, query: { limit: '100000', offset: '-4' } }),
    res,
  )

  assert.equal(res.statusCode, 200)
  const range = calls.find((call) => call.operation === 'range')
  assert.deepEqual(range?.args, [0, 499])
})

test('officer student search is pushed to the database and stripped of filter syntax', async () => {
  const { client, calls } = profileClient({ student: null })
  const res = response()

  await listOfficerStudentsHandler(
    request({ writer: client, query: { search: 'smith,(x)*' } }),
    res,
  )

  assert.equal(res.statusCode, 200)
  const filter = calls.find((call) => call.operation === 'or')
  assert.ok(typeof filter?.value === 'string')
  assert.ok(!(filter!.value as string).includes('('))
  assert.ok((filter!.value as string).includes('full_name.ilike.%smith'))
})

test('verifying another college student is reported as not found', async () => {
  const { client } = profileClient({ student: studentRow('college-b') })
  const res = response()

  await verifyOfficerStudentHandler(
    request({ writer: client, params: { id: 'student-1' } }),
    res,
  )

  assert.equal(res.statusCode, 404)
  assert.equal((res.payload as { code?: string }).code, 'not_found')
})

test('rejecting another college student is reported as not found', async () => {
  const { client } = profileClient({ student: studentRow('college-b') })
  const res = response()

  await rejectOfficerStudentHandler(
    request({ writer: client, params: { id: 'student-1' }, body: { reason: 'nope' } }),
    res,
  )

  assert.equal(res.statusCode, 404)
  assert.equal((res.payload as { code?: string }).code, 'not_found')
})

test('officer application list is college-scoped and bounded', async () => {
  const { client, calls } = applicationClient()
  const res = response()

  await listApplicationsHandler(
    request({ writer: client, query: { limit: '5000', offset: '10' } }),
    res,
  )

  assert.equal(res.statusCode, 200)
  assert.ok(
    calls.some(
      (call) =>
        call.operation === 'eq' && call.column === 'job.college_id' && call.value === 'college-a',
    ),
    'embedded job college filter must come from auth',
  )
  const range = calls.find((call) => call.operation === 'range')
  assert.deepEqual(range?.args, [10, 509])
})

test('officerAnalyticsHandler rejects unauthorized roles and missing college', async () => {
  const studentReq = {
    auth: { userId: 's-1', email: 's@ex.com', role: 'student', collegeId: 'college-a' },
    supabase: {} as SupabaseClient,
  } as unknown as Request
  const studentRes = response()
  await officerAnalyticsHandler(studentReq, studentRes)
  assert.equal(studentRes.statusCode, 403)

  const noCollegeReq = {
    auth: { userId: 'o-1', email: 'o@ex.com', role: 'placement-officer', collegeId: null },
    supabase: {} as SupabaseClient,
  } as unknown as Request
  const noCollegeRes = response()
  await officerAnalyticsHandler(noCollegeReq, noCollegeRes)
  assert.equal(noCollegeRes.statusCode, 403)
})

test('officerAnalyticsHandler queries database strictly scoped to auth.collegeId', async () => {
  const calls: { table?: string; column?: string; value?: unknown }[] = []
  const chain: Record<string, unknown> = {}
  chain.select = () => chain
  chain.eq = (column: string, value: unknown) => {
    calls.push({ column, value })
    return chain
  }
  chain.in = (column: string, value: unknown) => {
    calls.push({ column, value })
    return chain
  }
  chain.gte = () => chain
  chain.order = () => chain
  chain.limit = () => chain
  chain.then = (resolve: (arg: unknown) => unknown) => {
    return Promise.resolve(resolve({ data: [], error: null }))
  }

  const client = {
    from(table: string) {
      calls.push({ table })
      return chain
    },
  } as unknown as SupabaseClient

  const res = response()
  await officerAnalyticsHandler(request({ writer: client }), res)
  assert.equal(res.statusCode, 200)

  // Verify that queries to college-scoped tables filter by auth.collegeId ('college-a')
  const collegeFilters = calls.filter((c) => c.column === 'college_id')
  assert.ok(collegeFilters.length > 0)
  assert.ok(collegeFilters.every((c) => c.value === 'college-a'))
})

