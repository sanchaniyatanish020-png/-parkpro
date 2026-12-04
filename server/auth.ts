import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import type { Role, StaffPermissionKey, StaffPermissions } from '../src/types'
import { hasPermission } from '../src/lib/permissions'
import { db } from './db'
import { env } from './env'
import { findUserById, type UserRecord } from './repository'

export interface AuthUser {
  id: string
  username: string
  role: Role
  name: string
  permissions: StaffPermissions
  sessionId: string
}

export function hashPassword(password: string): string {
  return bcrypt.hashSync(password, 10)
}

export function verifyPassword(password: string, hash: string): boolean {
  return bcrypt.compareSync(password, hash)
}

export function issueToken(user: UserRecord): string {
  const sessionId = randomUUID()
  const token = jwt.sign(
    { role: user.role, username: user.username, name: user.name, ver: user.tokenVersion },
    env.jwtSecret,
    { subject: user.id, jwtid: sessionId, expiresIn: env.tokenTtl },
  )
  const payload = jwt.decode(token) as { exp: number }
  const now = new Date().toISOString()
  db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now)
  db
    .prepare('INSERT INTO auth_sessions (jti, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(sessionId, user.id, new Date(payload.exp * 1000).toISOString(), now)
  return token
}

export function revokeSession(sessionId: string): void {
  db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE jti = ? AND revoked_at IS NULL').run(
    new Date().toISOString(),
    sessionId,
  )
}

export function revokeUserSessions(userId: string): void {
  db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(
    new Date().toISOString(),
    userId,
  )
}

export function publicUser(user: UserRecord): AuthUser {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    name: user.name,
    permissions: user.permissions,
    sessionId: '',
  }
}

export const authenticate: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  const header = req.headers.authorization ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) {
    res.status(401).json({ error: 'Authentication required' })
    return
  }
  try {
    const payload = jwt.verify(token, env.jwtSecret)
    if (typeof payload === 'string' || !payload.sub || !payload.jti || payload.ver === undefined) {
      throw new Error('invalid token')
    }
    const user = findUserById(String(payload.sub))
    if (!user || !user.active || payload.ver !== user.tokenVersion) throw new Error('unknown user')
    const session = db.prepare('SELECT revoked_at, expires_at FROM auth_sessions WHERE jti = ?').get(String(payload.jti)) as
      | { revoked_at: string | null; expires_at: string }
      | undefined
    if (!session || session.revoked_at || Date.parse(session.expires_at) <= Date.now()) throw new Error('revoked session')
    req.user = { ...publicUser(user), sessionId: String(payload.jti) }
    next()
  } catch {
    res.status(401).json({ error: 'Session expired, please sign in again' })
  }
}

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ error: 'You do not have permission for this action' })
      return
    }
    next()
  }
}

export const requireOwner = requireRole('owner')

export function requirePermission(...anyOf: StaffPermissionKey[]): RequestHandler {
  return (req, res, next) => {
    if (!req.user || !anyOf.some((perm) => hasPermission(req.user!.role, req.user!.permissions, perm))) {
      res.status(403).json({ error: 'You do not have permission for this action' })
      return
    }
    next()
  }
}
