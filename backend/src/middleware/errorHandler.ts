import type { NextFunction, Request, Response } from 'express'
import { env } from '../config/env.js'
import { sendError } from '../utils/http.js'

// Body-parser / Multer failures carry a `status` (and sometimes `type`) that
// describe a client mistake, not a server fault. Mapping them keeps the API's
// error shape consistent and stops a malformed request from being reported as a
// 500.
function clientStatus(err: unknown): { status: number; code: string; message: string } | null {
  if (!err || typeof err !== 'object') return null
  const type = (err as { type?: unknown }).type
  const status = (err as { status?: unknown; statusCode?: unknown }).status
    ?? (err as { statusCode?: unknown }).statusCode

  if (type === 'entity.parse.failed' || (err instanceof SyntaxError && status === 400)) {
    return {
      status: 400,
      code: 'invalid_json',
      message: 'The request body is not valid JSON.',
    }
  }
  if (type === 'entity.too.large') {
    return {
      status: 413,
      code: 'payload_too_large',
      message: 'The request body is too large.',
    }
  }
  if (type === 'charset.unsupported' || type === 'encoding.unsupported') {
    return {
      status: 415,
      code: 'unsupported_body',
      message: 'The request body encoding is not supported.',
    }
  }
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return {
      status,
      code: 'invalid_request',
      message: 'The request could not be processed.',
    }
  }
  return null
}

// Express recognizes this as an error handler because it takes four arguments.
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  // Stack traces stay in development logs only; production logs the message.
  const logged =
    env.nodeEnv !== 'production' && err instanceof Error
      ? err.stack ?? err.message
      : err instanceof Error
      ? err.message
      : String(err)
  console.error('[mockmate-backend] Unhandled error:', logged)

  if (res.headersSent) {
    return
  }

  const client = clientStatus(err)
  if (client) {
    sendError(res, client.status, client.code, client.message)
    return
  }

  sendError(res, 500, 'internal_error', 'Internal server error')
}
