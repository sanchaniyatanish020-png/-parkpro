import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Role, Session, StaffPermissionKey, StaffPermissions } from '@/types'
import { AUTH_KEY, SESSION_KEY } from '@/lib/settings'
import { configureCacheIdentity, db } from '@/lib/db'
import { hasPermission, resolvePermissions } from '@/lib/permissions'
import { useSettings } from '@/state/SettingsContext'
import { api, ApiError, clearToken, hasToken, setToken, type ApiUser, type AuthResponse } from '@/lib/api'

interface StoredAuth {
  userId: string
  role: Role
  username: string
  name?: string
  method: Session['method']
  permissions?: StaffPermissions
  at: number
  exp?: number
  lastActive: number
  unlockSalt?: string
  unlockHash?: string
}

interface AuthContextValue {
  authenticated: boolean
  locked: boolean
  role: Role
  username: string
  userId: string
  name: string
  permissions: StaffPermissions
  can: (perm: StaffPermissionKey) => boolean
  method: Session['method'] | null
  signIn: (username: string, password: string, remember: boolean) => Promise<void>
  signInDemo: (role: Role, remember: boolean) => Promise<void>
  signOut: () => Promise<boolean>
  lock: () => void
  unlock: (password: string) => Promise<void>
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>
  touch: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)
const PENDING_SYNC_KEY = 'parkpro.pendingSync'

function readStored(): StoredAuth | null {
  try {
    const raw = localStorage.getItem(AUTH_KEY) ?? sessionStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as StoredAuth
    if (parsed.exp && Date.now() > parsed.exp) {
      localStorage.removeItem(AUTH_KEY)
      sessionStorage.removeItem(SESSION_KEY)
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function writeStored(record: StoredAuth, remember: boolean): void {
  try {
    if (remember) {
      localStorage.setItem(AUTH_KEY, JSON.stringify({ ...record, exp: Date.now() + 7 * 86_400_000 }))
      sessionStorage.removeItem(SESSION_KEY)
    } else {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(record))
      localStorage.removeItem(AUTH_KEY)
    }
  } catch {
    /* storage blocked — the session still lives in memory */
  }
}

function clearStored(): void {
  try {
    localStorage.removeItem(AUTH_KEY)
  } catch {
    /* storage can be unavailable in private or restricted contexts */
  }
  try {
    sessionStorage.removeItem(SESSION_KEY)
  } catch {
    /* ignore unavailable session storage */
  }
}

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
}

async function deriveUnlockHash(password: string, salt: Uint8Array): Promise<string | undefined> {
  if (!crypto.subtle) return undefined
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: new Uint8Array(salt).buffer, iterations: 120_000, hash: 'SHA-256' },
    key,
    256,
  )
  return toBase64(new Uint8Array(bits))
}

async function createUnlockVerifier(password: string): Promise<Pick<StoredAuth, 'unlockSalt' | 'unlockHash'>> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const unlockHash = await deriveUnlockHash(password, salt)
  return { unlockSalt: toBase64(salt), unlockHash }
}

async function verifyUnlockPassword(password: string, salt: string, expected: string): Promise<boolean> {
  const bytes = Uint8Array.from(atob(salt), (char) => char.charCodeAt(0))
  const actual = await deriveUnlockHash(password, bytes)
  return actual !== undefined && actual === expected
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const { t, settings, update } = useSettings()
  const initial = useRef<StoredAuth | null>(readStored()).current
  configureCacheIdentity(initial && hasToken() ? initial.userId ?? initial.username : null)

  const [session, setSession] = useState<StoredAuth | null>(() => (initial && hasToken() ? initial : null))
  const [locked, setLocked] = useState(() => {
    if (!initial || !hasToken() || settings.autoLockMin === 0) return false
    return Date.now() - initial.lastActive > settings.autoLockMin * 60_000
  })

  const lastActive = useRef(session?.lastActive ?? Date.now())
  const lastWrite = useRef(0)

  const role = session?.role ?? settings.role
  const username = session?.username ?? ''
  const userId = session?.userId ?? ''
  const name = session?.name ?? ''
  const permissions = useMemo(
    () => resolvePermissions(role, session?.permissions),
    [role, session?.permissions],
  )
  const can = useCallback(
    (perm: StaffPermissionKey) => hasPermission(role, permissions, perm),
    [role, permissions],
  )

  const signOut = useCallback(async () => {
    let pending = 0
    try {
      pending = Number(localStorage.getItem(PENDING_SYNC_KEY) ?? 0)
    } catch {
      pending = 0
    }
    if (pending > 0 && !window.confirm('Unsynced offline records will be permanently deleted. Sign out anyway?')) {
      return false
    }
    if (hasToken()) void api.logout().catch(() => undefined)
    clearToken()
    clearStored()
    setSession(null)
    setLocked(false)
    await db.clearAll().catch(() => undefined)
    configureCacheIdentity(null)
    try {
      localStorage.removeItem(PENDING_SYNC_KEY)
    } catch {
      /* storage can be unavailable */
    }
    return true
  }, [])

  const completeSignIn = useCallback(
    async (result: AuthResponse, method: Session['method'], keepSignedIn: boolean, password?: string) => {
      setToken(result.token, keepSignedIn)
      configureCacheIdentity(result.user.id)
      const at = Date.now()
      lastActive.current = at
      const verifier = password ? await createUnlockVerifier(password) : {}
      const record: StoredAuth = {
        userId: result.user.id,
        role: result.user.role,
        username: result.user.username,
        name: result.user.name,
        method,
        permissions: resolvePermissions(result.user.role, result.user.permissions),
        at,
        lastActive: at,
        ...verifier,
      }
      setSession(record)
      setLocked(false)
      writeStored(record, keepSignedIn)
      if (result.user.role === 'staff' && result.user.name) {
        update({ role: result.user.role, staffName: result.user.name, rememberDevice: keepSignedIn })
      } else if (result.user.role === 'owner' && result.user.name) {
        update({ role: result.user.role, ownerName: result.user.name, rememberDevice: keepSignedIn })
      } else {
        update({ role: result.user.role, rememberDevice: keepSignedIn })
      }
    },
    [update],
  )

  const signIn = useCallback(
    async (usernameInput: string, password: string, keepSignedIn: boolean) => {
      const result = await api.login(usernameInput.trim(), password)
      await completeSignIn(result, 'password', keepSignedIn, password)
    },
    [completeSignIn],
  )

  const signInDemo = useCallback(
    async (nextRole: Role, keepSignedIn: boolean) => {
      const result = await api.demoLogin(nextRole)
      await completeSignIn(result, 'demo', keepSignedIn)
    },
    [completeSignIn],
  )

  const authed = Boolean(session)

  useEffect(() => {
    if (!authed) return
    let active = true
    const applyUser = (user: ApiUser) => {
      configureCacheIdentity(user.id)
      const nextPerms = resolvePermissions(user.role, user.permissions)
      setSession((prev) => {
        if (!prev) return prev
        const next = { ...prev, role: user.role, username: user.username, name: user.name, permissions: nextPerms }
        writeStored(next, localStorage.getItem(AUTH_KEY) !== null)
        return next
      })
      if (user.role === 'staff' && user.name) {
        update({ staffName: user.name })
      } else if (user.role === 'owner' && user.name) {
        update({ ownerName: user.name })
      }
    }

    api
      .me()
      .then(({ user }) => {
        if (active) applyUser(user)
      })
      .catch((error: unknown) => {
        if (!active) return
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) signOut()
        // status 0 means the server is unreachable — keep the cached session for offline use.
      })

    const onUserEvent = (event: Event) => {
      const detail = (event as CustomEvent<ApiUser>).detail
      if (detail) applyUser(detail)
    }
    window.addEventListener('parkpro:user', onUserEvent)
    return () => {
      active = false
      window.removeEventListener('parkpro:user', onUserEvent)
    }
    // Re-run only when a session starts or ends, so live permission updates do not loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authed])

  useEffect(() => {
    const onUnauthorized = () => {
      clearStored()
      setSession(null)
      setLocked(false)
      configureCacheIdentity(null)
    }
    window.addEventListener('parkpro:unauthorized', onUnauthorized)
    return () => window.removeEventListener('parkpro:unauthorized', onUnauthorized)
  }, [])

  const touch = useCallback(() => {
    const now = Date.now()
    lastActive.current = now
    if (now - lastWrite.current > 30_000) {
      lastWrite.current = now
      setSession((prev) => {
        if (!prev) return prev
        const record = { ...prev, lastActive: now }
        writeStored(record, localStorage.getItem(AUTH_KEY) !== null)
        return record
      })
    }
  }, [])

  const lock = useCallback(() => {
    if (!session) return
    setLocked(true)
  }, [session])

  const unlock = useCallback(
    async (password: string) => {
      try {
        await api.unlock(password)
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 0) throw error
        if (!session?.unlockSalt || !session.unlockHash) {
          throw new Error(t('auth.offlineUnlockSetup'))
        }
        if (!(await verifyUnlockPassword(password, session.unlockSalt, session.unlockHash))) {
          throw new Error(t('auth.wrongPin'))
        }
      }
      setLocked(false)
      lastActive.current = Date.now()
    },
    [t, username, session?.unlockSalt, session?.unlockHash],
  )

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      const result = await api.changePassword(currentPassword, newPassword)
      setToken(result.token, localStorage.getItem(AUTH_KEY) !== null)
      const verifier = await createUnlockVerifier(newPassword)
      setSession((prev) => {
        if (!prev) return prev
        const next = { ...prev, ...verifier }
        writeStored(next, localStorage.getItem(AUTH_KEY) !== null)
        return next
      })
    },
    [],
  )

  useEffect(() => {
    if (!session) return
    const check = () => {
      if (locked) return
      const minutes = settings.autoLockMin
      if (minutes > 0 && Date.now() - lastActive.current > minutes * 60_000) {
        if (document.visibilityState === 'visible') lock()
        else setLocked(true)
      }
    }
    const interval = window.setInterval(check, 20_000)
    const onActivity = () => {
      if (!locked) touch()
    }
    window.addEventListener('pointerdown', onActivity, { passive: true })
    window.addEventListener('keydown', onActivity)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('pointerdown', onActivity)
      window.removeEventListener('keydown', onActivity)
      document.removeEventListener('visibilitychange', check)
    }
  }, [session, locked, settings.autoLockMin, lock, touch])

  const value = useMemo<AuthContextValue>(
    () => ({
      authenticated: Boolean(session),
      locked: Boolean(session) && locked,
      role,
      username,
      userId,
      name,
      permissions,
      can,
      method: session?.method ?? null,
      signIn,
      signInDemo,
      signOut,
      lock,
      unlock,
      changePassword,
      touch,
    }),
    [session, locked, role, username, userId, name, permissions, can, signIn, signInDemo, signOut, lock, unlock, changePassword, touch],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used inside AuthProvider')
  return context
}
