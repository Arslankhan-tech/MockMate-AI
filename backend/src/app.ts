import cors from 'cors'
import express, { type Express } from 'express'
import { env } from './config/env.js'
import { errorHandler } from './middleware/errorHandler.js'
import { notFound } from './middleware/notFound.js'
import { registerRoutes } from './routes/index.js'

export function createApp(): Express {
  const app = express()

  app.disable('x-powered-by')
  // Minimal security headers (no helmet dependency). CSP is intentionally not
  // set here because the frontend is served separately; the API only returns JSON.
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
    if (env.nodeEnv === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    }
    next()
  })
  app.use(
    cors({
      origin: env.frontendOrigins,
      credentials: true,
    }),
  )
  app.use(express.json({ limit: '1mb' }))

  registerRoutes(app)

  app.use(notFound)
  app.use(errorHandler)

  return app
}
