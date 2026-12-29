import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Request, Response } from 'express'
import type { SupabaseClient } from '@supabase/supabase-js'
import { errorHandler } from '../src/middleware/errorHandler.js'
import { sendDbError } from '../src/utils/http.js'
import { listUsersHandler } from '../src/controllers/admin.controller.js'

// Error-contract regressions:
//   * a malformed request body is a 400, never a 500,
//   * database/provider internals are logged, never echoed to the browser,
//   * no controller returns a raw `error.message` from Supabase.

const here = dirname(fileURLToPath(import.meta.url))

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
    headersSent: false,
  }
  return res as unknown as Response & { statusCode: number; payload: unknown }
}

function jsonBodyError(type: string, status: number): Error {
  const err = new SyntaxError('Unexpected token < in JSON at position 0')
  Object.assign(err, { type, status })
  return err
}

function runErrorHandler(err: unknown): Response & { statusCode: number; payload: unknown } {
  const res = response()
  const originalError = console.error
  console.error = () => {}
  try {
    errorHandler(err, {} as Request, res, (() => {}) as never)
  } finally {
    console.error = originalError
  }
  return res
}

test('malformed JSON bodies are rejected with 400, not 500', () => {
  const res = runErrorHandler(jsonBodyError('entity.parse.failed', 400))
  assert.equal(res.statusCode, 400)
  assert.deepEqual(res.payload, {
    error: 'The request body is not valid JSON.',
    code: 'invalid_json',
  })
})

test('oversized bodies are rejected with 413', () => {
  const res = runErrorHandler(jsonBodyError('entity.too.large', 413))
  assert.equal(res.statusCode, 413)
  assert.equal((res.payload as { code: string }).code, 'payload_too_large')
})

test('unknown errors return a generic 500 without the original message', () => {
  const res = runErrorHandler(new Error('password=hunter2 connection refused'))
  assert.equal(res.statusCode, 500)
  const body = res.payload as { error: string; code: string }
  assert.equal(body.code, 'internal_error')
  assert.equal(body.error, 'Internal server error')
  assert.doesNotMatch(body.error, /hunter2/)
})

test('sendDbError logs the database detail but returns only the safe message', () => {
  const res = response()
  const logged: unknown[] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => {
    logged.push(args)
  }
  try {
    sendDbError(
      res,
      500,
      'users_fetch_failed',
      'Could not load users.',
      Object.assign(new Error('relation "public.profiles" does not exist'), {
        code: '42P01',
        details: 'internal',
      }),
    )
  } finally {
    console.error = originalError
  }

  assert.equal(res.statusCode, 500)
  assert.deepEqual(res.payload, {
    error: 'Could not load users.',
    code: 'users_fetch_failed',
  })
  assert.equal(logged.length, 1)
})

test('admin user listing hides database errors from the client', async () => {
  const dbError = {
    message: 'relation "public.profiles" does not exist',
    code: '42P01',
  }

  const chain: Record<string, unknown> = {}
  chain.select = () => chain
  chain.order = () => chain
  chain.or = () => chain
  chain.eq = () => chain
  chain.range = async () => ({ data: null, error: dbError })

  const client = {
    from: () => chain,
  } as unknown as SupabaseClient

  const req = {
    auth: { userId: 'admin-1', role: 'super_admin', collegeId: null, accessToken: 'token' },
    supabaseWrite: client,
    params: {},
    query: {},
    body: {},
  } as unknown as Request

  const res = response()
  const originalError = console.error
  console.error = () => {}
  try {
    await listUsersHandler(req, res)
  } finally {
    console.error = originalError
  }

  assert.equal(res.statusCode, 500)
  const body = res.payload as { error: string; code: string }
  assert.equal(body.code, 'users_fetch_failed')
  assert.doesNotMatch(body.error, /profiles|relation|42P01/i)
})

test('no controller returns a raw database error message to the client', () => {
  const controllers = [
    'admin.controller.ts',
    'applications.controller.ts',
    'officerAuth.controller.ts',
    'jobs.controller.ts',
    'profile.controller.ts',
    'interviews.controller.ts',
    'practice.controller.ts',
    'problemSolving.controller.ts',
    'analytics.controller.ts',
    'account.controller.ts',
  ]

  // `sendError(res, <status>, '<code>', <something>.message)` is the pattern that
  // leaked PostgREST internals. Custom errors with curated messages are allowed
  // only through explicit providers (GroqError etc.), which are not matched here.
  const leak = /sendError\(\s*res,[^)]*?(?:updateError|fetchError|saveError|existingNextError|dbError|profileError|jobError|applicationError|collegeError|authError)\??\.message/

  for (const file of controllers) {
    const source = readFileSync(join(here, '..', 'src', 'controllers', file), 'utf8')
    assert.doesNotMatch(source, leak, `${file} echoes a raw database error message`)
  }
})
