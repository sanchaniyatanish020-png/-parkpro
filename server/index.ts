import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import compression from 'compression'
import cors from 'cors'
import express, { type ErrorRequestHandler } from 'express'
import { env } from './env'
import { db } from './db'
import { broadcast, closeStreams } from './events'
import { seedIfEmpty } from './seed'
import { startReminderScheduler } from './reminders'
import { HttpError } from './validate'
import { logEvent } from './logger'
import authRoutes from './routes/auth'
import bootstrapRoutes from './routes/bootstrap'
import demoRoutes from './routes/demo'
import eventRoutes from './routes/events'
import logRoutes from './routes/logs'
import passRoutes from './routes/passes'
import paymentRoutes from './routes/payments'
import reminderRoutes from './routes/reminders'
import scanRoutes from './routes/scans'
import siteRoutes from './routes/site'
import staffRoutes from './routes/staff'
import syncRoutes from './routes/sync'
import walkinRoutes from './routes/walkins'

seedIfEmpty()

const app = express()
app.set('trust proxy', 1)
app.disable('x-powered-by')

app.use((_req, res, next) => {
  const requestId = randomUUID()
  res.locals.requestId = requestId
  res.setHeader('X-Request-Id', requestId)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'SAMEORIGIN')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()')
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  if (env.isProd) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "worker-src 'self' blob:",
        "manifest-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'self'",
        "form-action 'self'",
      ].join('; '),
    )
  }
  next()
})

if (!env.isProd) app.use(cors({ origin: true }))
app.use(
  compression({
    // Compressing the event stream would buffer pings until the stream closes.
    filter: (req, res) => (req.path === '/api/events' ? false : compression.filter(req, res)),
  }),
)
app.use(express.json({ limit: '12mb' }))

app.use((req, res, next) => {
  const started = Date.now()
  res.on('finish', () => {
    logEvent(res.statusCode >= 500 ? 'error' : 'info', 'http_request', {
      requestId: res.locals.requestId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Date.now() - started,
    })
  })
  next()
})

// Any successful write is a reason for other devices to pull fresh data.
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next()
  const path = req.originalUrl.split('?')[0]
  if (path.startsWith('/api/auth') || path.startsWith('/api/events')) return next()
  res.on('finish', () => {
    if (res.statusCode < 400) broadcast(path)
  })
  next()
})

app.get('/api/health', (_req, res) => {
  try {
    db.prepare('SELECT 1 AS ok').get()
    res.json({ ok: true, database: 'ok', demoLogin: env.demoLogin, uptime: Math.round(process.uptime()) })
  } catch (error) {
    logEvent('error', 'health_check_failed', {
      requestId: res.locals.requestId,
      error: error instanceof Error ? error.message : 'unknown error',
    })
    res.status(503).json({ ok: false, database: 'unavailable' })
  }
})

app.use('/api/auth', authRoutes)
app.use('/api/events', eventRoutes)
app.use('/api/bootstrap', bootstrapRoutes)
app.use('/api/passes', passRoutes)
app.use('/api/payments', paymentRoutes)
app.use('/api/reminders', reminderRoutes)
app.use('/api/scans', scanRoutes)
app.use('/api/walkins', walkinRoutes)
app.use('/api/logs', logRoutes)
app.use('/api/site', siteRoutes)
app.use('/api/staff', staffRoutes)
app.use('/api/sync', syncRoutes)
app.use('/api/demo', demoRoutes)

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found' })
})

const distDir = resolve(process.cwd(), 'dist')
if (existsSync(distDir)) {
  app.use(
    express.static(distDir, {
      index: false,
      etag: true,
      setHeaders: (res, filePath) => {
        if (/[\\/]assets[\\/]/.test(filePath)) {
          // Vite emits content-hashed filenames — safe to cache forever.
          res.setHeader('Cache-Control', env.isProd ? 'public, max-age=31536000, immutable' : 'no-cache')
        } else if (/(index\.html|sw\.js|manifest\.webmanifest)$/.test(filePath)) {
          res.setHeader('Cache-Control', 'no-cache')
        } else {
          res.setHeader('Cache-Control', env.isProd ? 'public, max-age=86400' : 'no-cache')
        }
      },
    }),
  )
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next()
    res.setHeader('Cache-Control', 'no-cache')
    res.sendFile(join(distDir, 'index.html'))
  })
  logEvent('info', 'static_app_ready', { directory: distDir })
}

const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message })
    return
  }
  if (typeof error === 'object' && error && (error as { type?: string }).type === 'entity.too.large') {
    res.status(413).json({ error: 'Upload is too large' })
    return
  }
  logEvent('error', 'unhandled_request_error', {
    requestId: res.locals.requestId,
    error: error instanceof Error ? error.message : 'unknown error',
    stack: error instanceof Error ? error.stack : undefined,
  })
  res.status(500).json({ error: 'Something went wrong on the server', requestId: res.locals.requestId })
}
app.use(errorHandler)

const server = app.listen(env.port, () => {
  logEvent('info', 'server_started', { port: env.port, node: process.version, pid: process.pid })
  if (env.demoLogin) {
    logEvent('warn', 'demo_login_enabled', { production: env.isProd })
  }
  startReminderScheduler()
})

function shutdown() {
  logEvent('info', 'server_stopping', { signal: 'shutdown' })
  closeStreams()
  server.close(() => {
    db.close()
    process.exit(0)
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
