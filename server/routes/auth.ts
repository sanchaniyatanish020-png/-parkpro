import { Router, type Request } from 'express'
import {
  authenticate,
  hashPassword,
  issueToken,
  publicUser,
  requireOwner,
  revokeSession,
  revokeUserSessions,
  verifyPassword,
} from '../auth'
import { env } from '../env'
import { appendLog } from '../log'
import {
  findUserByUsername,
  clearLoginFailures,
  getLoginLockout,
  getLoginSecuritySummary,
  recordEmployeeLogin,
  recordEmployeeLogout,
  recordLoginFailure,
  recordLoginSuccess,
  updateUserPassword,
} from '../repository'
import { asObject, fail, oneOf, str } from '../validate'

const router = Router()

const WINDOW_MS = 5 * 60_000
const MAX_ATTEMPTS = 12
const attempts = new Map<string, { count: number; resetAt: number }>()

function guard(req: Request): string {
  const key = req.ip ?? 'unknown'
  const now = Date.now()
  const entry = attempts.get(key)
  if (!entry || entry.resetAt < now) {
    attempts.delete(key)
    return key
  }
  if (entry.count >= MAX_ATTEMPTS) fail(429, 'Too many attempts. Please wait a few minutes and try again.')
  return key
}

function recordFailure(key: string): void {
  const now = Date.now()
  const entry = attempts.get(key)
  if (!entry || entry.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS })
    return
  }
  entry.count += 1
}

function credential(value: unknown, field: string, min = 1): string {
  if (typeof value !== 'string') fail(400, `${field} must be text`)
  if (value.length < min) fail(400, `${field} is too short`)
  if (value.length > 128) fail(400, `${field} is too long (max 128)`)
  return value
}

function unlockedAccountKey(user: { username: string }): string {
  const accountKey = user.username.toLowerCase()
  const lock = getLoginLockout(accountKey)
  if (lock?.lockedUntil) {
    const remainingMs = new Date(lock.lockedUntil).getTime() - Date.now()
    if (remainingMs > 0) {
      fail(423, 'Your account is temporarily locked. Please try again after 15 minutes.')
    }
  }
  return accountKey
}

function recordCredentialFailure(req: Request, user: { username: string; id: string }, key: string) {
  recordFailure(key)
  return recordLoginFailure(user.username.toLowerCase(), user.username, user.id, req.ip ?? 'unknown')
}

router.post('/login', (req, res) => {
  const key = guard(req)
  const body = asObject(req.body)
  const username = str(body.username, 'Username', { max: 64 })
  const password = credential(body.password, 'Password')
  const user = findUserByUsername(username)
  const accountKey = user?.username.toLowerCase() ?? username.trim().toLowerCase()

  const existingLock = getLoginLockout(accountKey)
  if (existingLock?.lockedUntil) {
    const remainingMs = new Date(existingLock.lockedUntil).getTime() - Date.now()
    if (remainingMs > 0) {
      res.status(423).json({
        error: 'Your account has been temporarily locked due to multiple failed login attempts. Please try again after 15 minutes.',
        lockedUntil: existingLock.lockedUntil,
        remainingSeconds: Math.ceil(remainingMs / 1000),
      })
      return
    }
  }

  if (!user || !verifyPassword(password, user.passwordHash)) {
    recordFailure(key)
    const { failedCount, lockedUntil } = recordLoginFailure(accountKey, username.trim(), user?.id, key)
    if (failedCount >= 5 && lockedUntil) {
      res.status(423).json({
        error: 'Your account has been temporarily locked for 15 minutes.',
        lockedUntil,
        remainingSeconds: 15 * 60,
      })
      return
    }
    if (failedCount === 4) {
      fail(401, 'Warning: Only 1 login attempt remaining. Your account will be temporarily locked after another failed attempt.')
    }
    if (failedCount === 3) {
      fail(401, 'Warning: You have 2 login attempts remaining.')
    }
    fail(401, 'Invalid username or password.')
  }
  if (!user.active) fail(403, 'This staff account has been disabled. Contact the administrator.')
  attempts.delete(key)
  recordLoginSuccess(accountKey, user.username, user.id, key)
  recordEmployeeLogin(user.id)
  appendLog('auth', `${user.role === 'owner' ? 'Admin' : 'Staff'} (${user.username}) signed in`, 'success', {
    userId: user.id,
    username: user.username,
  })
  res.json({ token: issueToken(user), user: publicUser(user) })
})

router.get('/security', authenticate, requireOwner, (_req, res) => {
  res.json(getLoginSecuritySummary())
})

router.post('/demo', (req, res) => {
  if (!env.demoLogin) fail(404, 'Demo login is disabled')
  const body = asObject(req.body)
  const role = oneOf(body.role, 'role', ['owner', 'staff'] as const)
  const user = findUserByUsername(role === 'owner' ? 'admin' : 'staff')
  if (!user) fail(404, 'Demo account not found')
  if (!user.active) fail(403, 'This account is currently disabled')
  recordEmployeeLogin(user.id)
  appendLog('auth', `Demo ${role} signed in`, 'info', { userId: user.id, username: user.username })
  res.json({ token: issueToken(user), user: publicUser(user) })
})

router.post('/logout', authenticate, (req, res) => {
  revokeSession(req.user!.sessionId)
  recordEmployeeLogout(req.user!.id)
  appendLog('auth', `Staff (${req.user!.username}) signed out`, 'info', { userId: req.user!.id })
  res.json({ ok: true })
})

router.get('/me', authenticate, (req, res) => {
  res.json({ user: req.user })
})

router.post('/unlock', authenticate, (req, res) => {
  const key = guard(req)
  const body = asObject(req.body)
  const current = credential(body.password, 'Password')
  const user = findUserByUsername(req.user!.username)
  if (!user) fail(401, 'Account not found')
  const accountKey = unlockedAccountKey(user)
  if (!verifyPassword(current, user.passwordHash)) {
    const failure = recordCredentialFailure(req, user, key)
    if (failure.lockedUntil) fail(423, 'Your account is temporarily locked for 15 minutes.')
    fail(400, 'Current password is incorrect')
  }
  attempts.delete(key)
  clearLoginFailures(accountKey)
  res.json({ ok: true })
})

router.post('/password', authenticate, (req, res) => {
  const key = guard(req)
  const body = asObject(req.body)
  const current = credential(body.currentPassword, 'Current password')
  const next = credential(body.newPassword, 'New password', 8)

  const user = findUserByUsername(req.user!.username)
  if (!user) fail(401, 'Account not found')
  const accountKey = unlockedAccountKey(user)
  if (!verifyPassword(current, user.passwordHash)) {
    const failure = recordCredentialFailure(req, user, key)
    if (failure.lockedUntil) fail(423, 'Your account is temporarily locked for 15 minutes.')
    fail(400, 'Current password is incorrect')
  }
  attempts.delete(key)
  clearLoginFailures(accountKey)
  const updated = updateUserPassword(user.id, hashPassword(next))
  if (!updated) fail(401, 'Account not found')
  revokeUserSessions(user.id)
  appendLog('auth', `Password changed for ${user.username}`, 'warn', { userId: user.id })
  res.json({ ok: true, token: issueToken(updated) })
})

export default router
