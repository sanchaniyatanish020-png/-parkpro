import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type {
  AuditLog,
  Direction,
  LedgerPayment,
  NewPassInput,
  NewWalkInInput,
  ParkedItem,
  Pass,
  PayMode,
  PlanId,
  ReminderRecord,
  ReminderRunResult,
  ScanEvent,
  ScanFeedback,
  ScanOutcome,
  SiteStats,
  WalkIn,
} from '@/types'
import { db } from '@/lib/db'
import { api, ApiError, hasToken } from '@/lib/api'
import { startLiveUpdates } from '@/lib/live'
import { buildPaymentRecords } from '@/lib/payments'
import { daysLeft, normalizePlate, passStatus, uid } from '@/lib/utils'
import { useAuth } from '@/state/AuthContext'
import { useToast } from '@/state/ToastContext'
import { useSettings } from '@/state/SettingsContext'

type ScanSource = 'camera' | 'manual'

interface DataContextValue {
  ready: boolean
  bootError: boolean
  retryBoot: () => Promise<void>
  passes: Pass[]
  scans: ScanEvent[]
  walkins: WalkIn[]
  logs: AuditLog[]
  payments: LedgerPayment[]
  reminders: ReminderRecord[]
  parked: ParkedItem[]
  expiring: Pass[]
  stats: SiteStats
  pendingCount: number
  online: boolean
  syncing: boolean
  lastSync: string | null
  findPass: (query: string) => Pass | undefined
  scan: (text: string, source: ScanSource, eventId?: string) => Promise<ScanFeedback>
  createPass: (input: NewPassInput) => Promise<Pass>
  updatePass: (pass: Pass) => Promise<Pass>
  renewPass: (
    pass: Pass,
    plan: PlanId,
    payment: PayMode,
    options?: { transactionId?: string; paidAmount?: number; paymentReceived?: boolean },
  ) => Promise<Pass>
  collectPassPayment: (
    passId: string,
    payload: { amount: number; paymentMode: PayMode; transactionId?: string; note?: string },
  ) => Promise<Pass>
  refundPassAdvance: (
    passId: string,
    payload: { amount: number; paymentMode: PayMode; note?: string },
  ) => Promise<Pass>
  deletePass: (id: string) => Promise<void>
  deleteWrongPayment: (paymentId: string) => Promise<void>
  editWrongPayment: (
    paymentId: string,
    payload: {
      amount: number
      paymentMode: PayMode
      transactionId?: string
      name?: string
      phone?: string
      vehicle?: string
    },
  ) => Promise<void>
  addWalkIn: (input: NewWalkInInput) => Promise<WalkIn>
  updateSite: (patch: {
    name?: string
    capacity?: number
    monthlyRate?: number
    rateCar?: number
    rateSuv?: number
    rateBike?: number
    rateEv?: number
    upiId?: string
    upiName?: string
    remindersEnabled?: boolean
    reminderDays?: number
    whatsappTemplate?: string
    whatsappLang?: string
  }) => Promise<boolean>
  markReminder: (
    passId: string,
    message?: string,
    options?: { channel?: ReminderRecord['channel']; status?: ReminderRecord['status']; reminderType?: string },
  ) => Promise<void>
  runReminders: () => Promise<ReminderRunResult>
  syncNow: (manual?: boolean) => Promise<void>
  refresh: () => Promise<boolean>
  reset: () => Promise<void>
  clearLogs: () => Promise<void>
}

const DataContext = createContext<DataContextValue | null>(null)

const LAST_SYNC_KEY = 'parkpro.lastSync'
const PENDING_SYNC_KEY = 'parkpro.pendingSync'

function sortByAtDesc<T extends { at: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
}

/** Server rows win, but records captured offline are kept until they sync. */
function mergePending<T extends { id: string; synced: boolean }>(cached: T[], remote: T[]): T[] {
  const remoteIds = new Set(remote.map((item) => item.id))
  return [...cached.filter((item) => !item.synced && !remoteIds.has(item.id)), ...remote]
}

function preferPass(a: Pass, b: Pass, now: Date): Pass {
  const aActive = passStatus(a, now) !== 'expired'
  const bActive = passStatus(b, now) !== 'expired'
  if (aActive !== bActive) return aActive ? a : b
  const aExpiry = new Date(a.endDate).getTime()
  const bExpiry = new Date(b.endDate).getTime()
  if (aExpiry !== bExpiry) return aExpiry > bExpiry ? a : b
  const aCreated = new Date(a.createdAt).getTime()
  const bCreated = new Date(b.createdAt).getTime()
  if (aCreated !== bCreated) return aCreated > bCreated ? a : b
  return a.id < b.id ? a : b
}

function tokenFromPayload(text: string): string {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      const val = parsed.token ?? parsed.pass ?? parsed.p
      if (typeof val === 'string' && val.trim()) return val.trim().toUpperCase()
    } catch {
      /* not valid JSON */
    }
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed)
      const param = url.searchParams.get('p') ?? url.searchParams.get('token') ?? url.searchParams.get('pass')
      if (param) return param.toUpperCase()
      const last = url.pathname.split('/').filter(Boolean).pop()
      if (last) return last.toUpperCase()
    } catch {
      /* treat as raw text */
    }
  }
  const prkpMatch = trimmed.match(/PRKP-[A-Z0-9]+/i)
  if (prkpMatch) return prkpMatch[0].toUpperCase()
  return trimmed.toUpperCase().replace(/\s+/g, '')
}

export function DataProvider({ children }: { children: ReactNode }) {
  const { settings, update, t } = useSettings()
  const { toast } = useToast()
  const { name: collectorName, username: collectorUsername, userId, role, permissions, can } = useAuth()
  const permissionFingerprint = `${role}:${JSON.stringify(permissions)}`

  const [passes, setPasses] = useState<Pass[]>([])
  const [scans, setScans] = useState<ScanEvent[]>([])
  const [walkins, setWalkins] = useState<WalkIn[]>([])
  const [logs, setLogs] = useState<AuditLog[]>([])
  const [payments, setPayments] = useState<LedgerPayment[]>([])
  const [reminders, setReminders] = useState<ReminderRecord[]>([])
  const [ready, setReady] = useState(false)
  const [bootError, setBootError] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [lastSync, setLastSync] = useState<string | null>(() => localStorage.getItem(LAST_SYNC_KEY))
  const [browserOnline, setBrowserOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  )
  const [serverReachable, setServerReachable] = useState(true)

  const online = browserOnline && serverReachable && !settings.simulateOffline
  const onlineRef = useRef(online)
  onlineRef.current = online
  const passesRef = useRef(passes)
  passesRef.current = passes
  const scansRef = useRef(scans)
  scansRef.current = scans
  const walkinsRef = useRef(walkins)
  walkinsRef.current = walkins
  const logsRef = useRef(logs)
  logsRef.current = logs
  const paymentsRef = useRef(payments)
  paymentsRef.current = payments
  const inFlightScansRef = useRef(new Map<string, Promise<ScanFeedback>>())

  const pendingCount = useMemo(
    () => scans.filter((s) => !s.synced).length + walkins.filter((w) => !w.synced).length,
    [scans, walkins],
  )
  const pendingRef = useRef(pendingCount)
  pendingRef.current = pendingCount

  useEffect(() => {
    try {
      if (pendingCount > 0) localStorage.setItem(PENDING_SYNC_KEY, String(pendingCount))
      else localStorage.removeItem(PENDING_SYNC_KEY)
    } catch {
      /* the in-memory queue count still works when storage is blocked */
    }
  }, [pendingCount])

  const hydrate = useCallback(async () => {
    if (!hasToken()) return
    let payload: Awaited<ReturnType<typeof api.bootstrap>>
    try {
      payload = await api.bootstrap()
      setServerReachable(true)
    } catch (error) {
      if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) setServerReachable(false)
      throw error
    }
    const nextScans = sortByAtDesc(mergePending(scansRef.current, payload.scans))
    const nextWalkins = sortByAtDesc(mergePending(walkinsRef.current, payload.walkins))
    const nextLogs = sortByAtDesc(payload.logs)
    const nextPayments = payload.payments ?? []

    passesRef.current = payload.passes
    scansRef.current = nextScans
    walkinsRef.current = nextWalkins
    logsRef.current = nextLogs
    paymentsRef.current = nextPayments
    setPasses(payload.passes)
    setScans(nextScans)
    setWalkins(nextWalkins)
    setLogs(nextLogs)
    setPayments(nextPayments)
    setReminders(payload.reminders ?? [])
    update({
      siteName: payload.site.name,
      capacity: payload.site.capacity,
      monthlyRate: payload.site.monthlyRate ?? 1800,
      rateCar: payload.site.rateCar ?? 1800,
      rateSuv: payload.site.rateSuv ?? 1800,
      rateBike: payload.site.rateBike ?? 1200,
      rateEv: payload.site.rateEv ?? 1800,
      upiId: payload.site.upiId ?? '',
      upiName: payload.site.upiName ?? '',
      remindersEnabled: payload.site.remindersEnabled ?? false,
      reminderDays: payload.site.reminderDays ?? 3,
      whatsappTemplate: payload.site.whatsappTemplate ?? '',
      whatsappLang: payload.site.whatsappLang ?? 'en',
      whatsappConfigured: payload.site.whatsappConfigured ?? false,
    })
    if (payload.user) {
      window.dispatchEvent(new CustomEvent('parkpro:user', { detail: payload.user }))
    }
    setLastSync(payload.at)
    setReady(true)
    setBootError(false)
    try {
      localStorage.setItem(LAST_SYNC_KEY, payload.at)
    } catch {
      /* the in-memory timestamp still works when storage is blocked */
    }

    void Promise.all([
      db.replacePasses(payload.passes),
      db.replaceScans(nextScans),
      db.replaceWalkIns(nextWalkins),
      db.replaceLogs(nextLogs),
      db.replacePayments(nextPayments),
      db.putMeta('reminders', payload.reminders ?? []),
      db.putMeta('snapshot', { permissions: permissionFingerprint, at: payload.at }),
    ]).catch(() => undefined)
  }, [update, permissionFingerprint])

  const addLog = useCallback(async (entry: Omit<AuditLog, 'id' | 'at'> & { at?: string }) => {
    const log: AuditLog = {
      id: uid('log_'),
      at: entry.at ?? new Date().toISOString(),
      kind: entry.kind,
      message: entry.message,
      level: entry.level,
      meta: entry.meta,
    }
    setLogs((prev) => [log, ...prev])
    void db.putLog(log)
    return log
  }, [])

  const findPass = useCallback(
    (query: string): Pass | undefined => {
      const raw = query.trim()
      if (!raw) return undefined
      const token = tokenFromPayload(raw)
      const tokenMatch = passes.find((p) => p.token.toUpperCase() === token)
      if (tokenMatch) return tokenMatch
      const plate = normalizePlate(raw)
      const digits = raw.replace(/\D/g, '').slice(-10)
      const now = new Date()
      let match: Pass | undefined
      for (const pass of passes) {
        if (pass.vehicle !== plate && (digits.length < 10 || pass.phone !== digits)) continue
        match = match ? preferPass(match, pass, now) : pass
      }
      return match
    },
    [passes],
  )

  const recordLocalScan = useCallback((event: ScanEvent) => {
    const next = scansRef.current.some((item) => item.id === event.id)
      ? scansRef.current
      : sortByAtDesc([event, ...scansRef.current])
    scansRef.current = next
    setScans(next)
    void db.putScan(event).catch(() => undefined)
  }, [])

  /** Same rules the API applies — used when the gate device has no connection. */
  const scanLocally = useCallback(
    (text: string, source: ScanSource, eventId = uid('s_'), at = new Date().toISOString()): ScanFeedback => {
      const pass = findPass(text)
      const synced = false

      if (!pass) {
        const event: ScanEvent = {
          id: eventId,
          token: text.slice(0, 48),
          direction: 'DENIED',
          outcome: 'unknown',
          at,
          source,
          synced,
        }
        recordLocalScan(event)
        return { outcome: 'unknown', direction: 'DENIED', at, message: text, eventId, kind: 'not_found', pendingSync: true }
      }

      const now = new Date(at)
      const status = passStatus(pass, now)
      const history = [...scansRef.current]
        .filter((s) => s.passId === pass.id && s.direction !== 'DENIED' && Date.parse(s.at) <= Date.parse(at))
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
      const lastReal = history[history.length - 1]
      const nextDirection: Direction = lastReal?.direction === 'IN' ? 'OUT' : 'IN'
      const outcome: ScanOutcome = status === 'expired' ? 'expired' : status === 'expiring' ? 'expiring' : 'success'
      const direction: Direction = status === 'expired' ? 'DENIED' : nextDirection

      const event: ScanEvent = {
        id: eventId,
        passId: pass.id,
        token: pass.token,
        name: pass.name,
        phone: pass.phone,
        vehicle: pass.vehicle,
        photo: pass.photo,
        direction,
        outcome,
        at,
        source,
        synced,
      }
      recordLocalScan(event)
      return { outcome, direction, pass, daysLeft: daysLeft(pass.endDate, now), at, eventId, pendingSync: true }
    },
    [findPass, recordLocalScan],
  )

  const scan = useCallback(
    async (text: string, source: ScanSource, suppliedEventId?: string): Promise<ScanFeedback> => {
      const eventId = suppliedEventId ?? uid('s_')
      const existing = scansRef.current.find((event) => event.id === eventId)
      if (existing) {
        const pass = existing.passId ? passesRef.current.find((item) => item.id === existing.passId) : undefined
        const expired = existing.outcome === 'expired' || (pass ? passStatus(pass) === 'expired' : false)
        return {
          outcome: expired ? 'expired' : existing.outcome,
          direction: expired ? 'DENIED' : existing.direction,
          pass,
          daysLeft: pass ? daysLeft(pass.endDate) : undefined,
          at: existing.at,
          message: existing.token,
          eventId: existing.id,
          kind: existing.outcome === 'unknown' ? 'not_found' : 'scan',
          pendingSync: !existing.synced,
        }
      }

      const active = inFlightScansRef.current.get(eventId)
      if (active) return active

      const task = (async (): Promise<ScanFeedback> => {
        const pendingScans = scansRef.current.filter((scan) => !scan.synced)
        if (pendingScans.length > 0) {
          const latestPendingAt = Math.max(...pendingScans.map((scan) => Date.parse(scan.at)))
          const at = new Date(Math.max(Date.now(), latestPendingAt + 1)).toISOString()
          return scanLocally(text, source, eventId, at)
        }

        if (onlineRef.current) {
          try {
            const response = await api.scan(text, source, eventId)
            const nextScans = sortByAtDesc([
              response.event,
              ...scansRef.current.filter((event) => event.id !== response.event.id),
            ])
            scansRef.current = nextScans
            setScans(nextScans)
            void db.putScan(response.event).catch(() => undefined)
            if (response.pass) {
              const updatedPass = response.pass
              const nextPasses = passesRef.current.map((p) => (p.id === updatedPass.id ? updatedPass : p))
              passesRef.current = nextPasses
              setPasses(nextPasses)
            }
            const label = response.direction === 'IN' ? 'Entry' : response.direction === 'OUT' ? 'Exit' : 'Denied'
            await addLog({
              kind: 'scan',
              message: response.pass
                ? `${label} · ${response.pass.name} · ${response.pass.vehicle}${
                    response.outcome === 'expiring' ? ' · expiring' : ''
                  }${response.outcome === 'expired' ? ' · pass expired' : ''}`
                : 'Unknown pass scanned',
              level:
                response.direction === 'DENIED' ? 'error' : response.outcome === 'expiring' ? 'warn' : 'success',
              meta: { passId: response.pass?.id, direction: response.direction },
            })
            return {
              outcome: response.outcome,
              direction: response.direction,
              pass: response.pass,
              daysLeft: response.daysLeft,
              at: response.at,
              message: response.message,
              eventId: response.event.id,
              kind: response.notFound ? 'not_found' : 'scan',
            }
          } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 0) {
              throw error instanceof Error ? error : new Error('Scan failed')
            }
          }
        }
        return scanLocally(text, source, eventId)
      })()

      inFlightScansRef.current.set(eventId, task)
      try {
        return await task
      } finally {
        if (inFlightScansRef.current.get(eventId) === task) inFlightScansRef.current.delete(eventId)
      }
    },
    [addLog, scanLocally],
  )

  const createPass = useCallback(
    async (input: NewPassInput): Promise<Pass> => {
      const now = new Date()
      let token = `PRKP-${uid().slice(0, 6).toUpperCase()}`
      while (passes.some((p) => p.token === token)) token = `PRKP-${uid('').slice(0, 6).toUpperCase()}`
      const pass: Pass = {
        id: uid('p_'),
        token,
        name: input.name.trim(),
        phone: input.phone.trim(),
        vehicle: normalizePlate(input.vehicle),
        vehicleType: input.vehicleType,
        plan: input.plan,
        startDate: input.startDate,
        endDate: input.endDate,
        amount: input.amount,
        paymentStatus:
          input.paymentReceived === false
            ? 'pending'
            : (input.paidAmount ?? input.amount) >= input.amount
              ? 'paid'
              : (input.paidAmount ?? 0) > 0
                ? 'partial'
                : 'pending',
        paidAmount: input.paymentReceived === false ? 0 : (input.paidAmount ?? input.amount),
        paymentMode: input.paymentMode ?? 'cash',
        transactionId: input.paymentReceived === false ? undefined : input.transactionId?.trim() || undefined,
        collectedBy: collectorName || undefined,
        collectedByUsername: collectorUsername || undefined,
        slot: input.slot?.trim() || undefined,
        companyName: input.companyName?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
        photo: input.photo,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      }
      const response = await api.createPass({
        ...pass,
        paymentReceived: input.paymentReceived ?? true,
        pricingMode: input.pricingMode ?? 'prorated',
      })
      const savedPass = response.pass ?? pass
      setPasses((prev) => [savedPass, ...prev])
      void db.putPass(savedPass)
      if (response.payment) {
        setPayments((prev) => [response.payment!, ...prev.filter((item) => item.id !== response.payment!.id)])
        void db.putPayment(response.payment)
      }
      await addLog({
        kind: 'pass',
        message: `New ${input.plan.replace('_', ' ')} pass · ${savedPass.name} · ${savedPass.vehicle} · ₹${input.amount} (${savedPass.paymentMode})`,
        level: 'success',
        meta: { passId: savedPass.id, amount: input.amount, payment: savedPass.paymentMode },
      })
      return savedPass
    },
    [passes, addLog, collectorName, collectorUsername],
  )

  const updatePass = useCallback(async (pass: Pass): Promise<Pass> => {
    const result = await api.updatePass(pass)
    const saved = result.pass ?? pass
    setPasses((prev) => prev.map((p) => (p.id === saved.id ? saved : p)))
    void db.putPass(saved)
    return saved
  }, [])

  const renewPass = useCallback(
    async (
      pass: Pass,
      plan: PlanId,
      payment: PayMode,
      options?: { transactionId?: string; paidAmount?: number; paymentReceived?: boolean },
    ): Promise<Pass> => {
      const result = await api.renewPass(pass.id, {
        renewalId: uid('renew_'),
        plan,
        paymentMode: payment,
        transactionId: options?.transactionId,
        paidAmount: options?.paidAmount,
        paymentReceived: options?.paymentReceived,
      })
      setPasses((prev) => prev.map((p) => (p.id === pass.id ? result.pass : p)))
      void db.putPass(result.pass)
      if (result.payment) {
        setPayments((prev) => [result.payment!, ...prev.filter((item) => item.id !== result.payment!.id)])
        void db.putPayment(result.payment)
      }
      await addLog({
        kind: 'pass',
        message: `Renewed ${pass.name} · ${pass.vehicle} · monthly · ₹${result.payment?.amount ?? 0} (${payment})`,
        level: 'success',
        meta: {
          passId: pass.id,
          renewalId: result.payment?.sourceId,
          amount: result.payment?.amount ?? 0,
          payment,
          collectedBy: collectorName || undefined,
          collectedByUsername: collectorUsername || undefined,
        },
      })
      return result.pass
    },
    [addLog, collectorName, collectorUsername],
  )

  const collectPassPayment = useCallback(
    async (
      passId: string,
      payload: { amount: number; paymentMode: PayMode; transactionId?: string; note?: string },
    ): Promise<Pass> => {
      const result = await api.collectPassPayment(passId, payload)
      setPasses((prev) => prev.map((p) => (p.id === passId ? result.pass : p)))
      void db.putPass(result.pass)
      if (result.payment) {
        setPayments((prev) => [result.payment, ...prev.filter((item) => item.id !== result.payment.id)])
        void db.putPayment(result.payment)
      }
      return result.pass
    },
    [],
  )

  const refundPassAdvance = useCallback(
    async (passId: string, payload: { amount: number; paymentMode: PayMode; note?: string }): Promise<Pass> => {
      const result = await api.refundPassAdvance(passId, payload)
      setPasses((prev) => prev.map((p) => (p.id === passId ? result.pass : p)))
      void db.putPass(result.pass)
      if (result.payment) {
        const enriched = {
          ...result.payment,
          customerName: result.pass.name,
          phone: result.pass.phone,
          vehicle: result.pass.vehicle,
          vehicleType: result.pass.vehicleType,
          photo: result.pass.photo,
        }
        setPayments((prev) => [enriched, ...prev.filter((item) => item.id !== enriched.id)])
        void db.putPayment(enriched)
      }
      return result.pass
    },
    [],
  )

  const deletePass = useCallback(
    async (id: string) => {
      const pass = passes.find((p) => p.id === id)
      await api.deletePass(id)
      setPasses((prev) => prev.filter((p) => p.id !== id))
      void db.deletePass(id)
      if (pass) {
        await addLog({ kind: 'pass', message: `Pass deleted · ${pass.name} · ${pass.vehicle}`, level: 'warn' })
      }
    },
    [passes, addLog],
  )

  const deleteWrongPayment = useCallback(async (paymentId: string) => {
    const result = await api.deletePayment(paymentId)
    if (result.reversal) {
      setPayments((prev) => [result.reversal!, ...prev.filter((item) => item.id !== result.reversal!.id)])
      void db.putPayment(result.reversal)
    }
    if (result.deletedWalkInId) {
      setWalkins((prev) => prev.filter((w) => w.id !== result.deletedWalkInId))
    }
    if (result.deletedPassId) {
      setPasses((prev) => prev.filter((p) => p.id !== result.deletedPassId))
      void db.deletePass(result.deletedPassId)
    } else if (result.updatedPass) {
      setPasses((prev) => prev.map((p) => (p.id === result.updatedPass!.id ? result.updatedPass! : p)))
      void db.putPass(result.updatedPass)
    }
  }, [])

  const editWrongPayment = useCallback(
    async (
      paymentId: string,
      payload: {
        amount: number
        paymentMode: PayMode
        transactionId?: string
        name?: string
        phone?: string
        vehicle?: string
      },
    ) => {
      const result = await api.editPayment(paymentId, payload)
      const enrichedPayment = result.payment
        ? {
            ...result.payment,
            customerName: result.updatedWalkIn?.name ?? result.updatedPass?.name ?? result.payment.customerName,
            phone: result.updatedWalkIn?.phone ?? result.updatedPass?.phone ?? result.payment.phone,
            vehicle: result.updatedWalkIn?.vehicle ?? result.updatedPass?.vehicle ?? result.payment.vehicle,
            vehicleType:
              result.updatedWalkIn?.vehicleType ?? result.updatedPass?.vehicleType ?? result.payment.vehicleType,
            photo: result.updatedWalkIn?.photo ?? result.updatedPass?.photo ?? result.payment.photo,
          }
        : null
      setPayments((prev) => {
        const next = prev.filter(
          (item) =>
            item.id !== (result.reversal?.id ?? '') && item.id !== (enrichedPayment?.id ?? ''),
        )
        if (enrichedPayment) next.unshift(enrichedPayment)
        if (result.reversal) next.unshift(result.reversal)
        return next
      })
      if (result.reversal) void db.putPayment(result.reversal)
      if (enrichedPayment) void db.putPayment(enrichedPayment)
      if (result.updatedWalkIn) {
        setWalkins((prev) => prev.map((w) => (w.id === result.updatedWalkIn!.id ? result.updatedWalkIn! : w)))
      }
      if (result.updatedPass) {
        setPasses((prev) => prev.map((p) => (p.id === result.updatedPass!.id ? result.updatedPass! : p)))
        void db.putPass(result.updatedPass)
      }
    },
    [],
  )

  const addWalkIn = useCallback(
    async (input: NewWalkInInput): Promise<WalkIn> => {
      const entry: WalkIn = {
        id: uid('w_'),
        name: input.name.trim(),
        phone: input.phone.trim(),
        vehicle: input.vehicle ? normalizePlate(input.vehicle) : undefined,
        vehicleType: input.vehicleType,
        photo: input.photo,
        amount: input.amount,
        paymentMode: input.paymentMode ?? 'cash',
        transactionId: input.transactionId?.trim() || undefined,
        collectedBy: collectorName || undefined,
        collectedByUsername: collectorUsername || undefined,
        at: new Date().toISOString(),
        synced: onlineRef.current,
      }
      let savedEntry = entry
      if (onlineRef.current) {
        try {
          const response = await api.createWalkIn(entry)
          if (response.walkin) savedEntry = response.walkin
          if (response.payment) {
            setPayments((prev) => [response.payment!, ...prev.filter((item) => item.id !== response.payment!.id)])
            void db.putPayment(response.payment)
          }
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 0) throw error
          savedEntry = { ...entry, synced: false }
        }
      }
      await db.putWalkIn(savedEntry)
      setWalkins((prev) => [savedEntry, ...prev])
      await addLog({
        kind: 'walkin',
        message: `Walk-in · ${savedEntry.name} · ${savedEntry.vehicle ?? 'no vehicle'} · ₹${savedEntry.amount} (${savedEntry.paymentMode})${
          savedEntry.synced ? '' : ' · queued offline'
        }`,
        level: 'success',
        meta: { amount: savedEntry.amount, payment: savedEntry.paymentMode },
      })
      return savedEntry
    },
    [addLog, collectorName, collectorUsername],
  )

  const syncingRef = useRef(false)

  const syncNow = useCallback(
    async (manual = true) => {
      if (!onlineRef.current || syncingRef.current) {
        if (manual && !onlineRef.current) toast({ message: t('common.offlineBanner'), tone: 'warning' })
        return
      }
      const pendingScans = scansRef.current.filter((s) => !s.synced)
      const pendingWalkins = walkinsRef.current.filter((w) => !w.synced)
      const total = pendingScans.length + pendingWalkins.length
      if (total === 0) {
        setLastSync(new Date().toISOString())
        if (manual) toast({ message: t('history.allSynced'), tone: 'success' })
        return
      }

      syncingRef.current = true
      setSyncing(true)
      try {
        const scanChunks = Array.from({ length: Math.ceil(pendingScans.length / 500) }, (_, index) =>
          pendingScans.slice(index * 500, (index + 1) * 500),
        )
        const walkinChunks = Array.from({ length: Math.ceil(pendingWalkins.length / 500) }, (_, index) =>
          pendingWalkins.slice(index * 500, (index + 1) * 500),
        )
        const canonicalScans = new Map<string, ScanEvent>()
        const canonicalWalkins = new Map<string, WalkIn>()
        let syncedAt = new Date().toISOString()
        const batchCount = Math.max(scanChunks.length, walkinChunks.length)
        for (let index = 0; index < batchCount; index += 1) {
          const scans = scanChunks[index] ?? []
          const walkins = walkinChunks[index] ?? []
          const result = await api.sync({ scans, walkins })
          if (result.scans !== scans.length || result.walkins !== walkins.length) {
            throw new Error(t('toast.syncIncomplete'))
          }
          const returnedScanIds = new Set(result.reconciledScans?.map((scan) => scan.id) ?? [])
          if (scans.some((scan) => !returnedScanIds.has(scan.id))) {
            throw new Error(t('toast.syncIncomplete'))
          }
          const returnedWalkinIds = new Set(result.reconciledWalkins?.map((walkin) => walkin.id) ?? [])
          if (walkins.some((walkin) => !returnedWalkinIds.has(walkin.id))) {
            throw new Error(t('toast.syncIncomplete'))
          }
          result.reconciledScans?.forEach((scan) => canonicalScans.set(scan.id, scan))
          result.reconciledWalkins?.forEach((walkin) => canonicalWalkins.set(walkin.id, walkin))
          syncedAt = result.at
        }

        const scanIds = new Set(pendingScans.map((s) => s.id))
        const walkinIds = new Set(pendingWalkins.map((w) => w.id))
        const submittedScans = pendingScans.map((scan) => canonicalScans.get(scan.id) ?? { ...scan, synced: true })
        const nextScans = sortByAtDesc(
          scansRef.current.map((s) => (scanIds.has(s.id) ? canonicalScans.get(s.id) ?? { ...s, synced: true } : s)),
        )
        const nextWalkins = sortByAtDesc(
          walkinsRef.current.map((w) =>
            walkinIds.has(w.id) ? canonicalWalkins.get(w.id) ?? { ...w, synced: true } : w,
          ),
        )
        scansRef.current = nextScans
        walkinsRef.current = nextWalkins
        setScans(nextScans)
        setWalkins(nextWalkins)
        void Promise.all([
          ...submittedScans.map((scan) => db.putScan(scan)),
          ...pendingWalkins.map((walkin) =>
            db.putWalkIn(canonicalWalkins.get(walkin.id) ?? { ...walkin, synced: true }),
          ),
        ]).catch(() => undefined)
        setLastSync(syncedAt)
        try {
          localStorage.setItem(LAST_SYNC_KEY, syncedAt)
        } catch {
          /* the in-memory timestamp still works when storage is blocked */
        }
        try {
          await hydrate()
        } catch {
          /* canonical submissions are applied; the next pull refreshes related history */
        }
        await addLog({
          kind: 'sync',
          message: `${total} records uploaded to the server`,
          level: 'success',
          meta: { count: total },
        })
        toast({ message: t('toast.synced'), tone: 'success' })
      } catch (error) {
        toast({ message: error instanceof Error ? error.message : t('toast.error'), tone: 'error' })
      } finally {
        syncingRef.current = false
        setSyncing(false)
      }
    },
    [toast, t, addLog],
  )

  const refresh = useCallback(async (): Promise<boolean> => {
    try {
      await hydrate()
      return true
    } catch {
      toast({ message: t('common.offlineBanner'), tone: 'warning' })
      return false
    }
  }, [hydrate, toast, t])

  const retryBoot = useCallback(async () => {
    const loaded = await refresh()
    setBootError(!loaded)
  }, [refresh])

  // Background pull: failures are silent because cached data is still shown.
  const pulling = useRef(false)
  const pullRemote = useCallback(async () => {
    if (pulling.current) return
    pulling.current = true
    try {
      await hydrate()
    } catch {
      /* offline or server hiccup — keep showing the cached snapshot */
    } finally {
      pulling.current = false
    }
  }, [hydrate])

  useEffect(() => {
    if (!hasToken()) return
    return startLiveUpdates({
      isOnline: () => onlineRef.current,
      onChange: () => void pullRemote(),
    })
  }, [pullRemote])

  const reset = useCallback(async () => {
    if (import.meta.env.PROD) return
    setReady(false)
    try {
      await api.resetDemo()
      await hydrate()
      toast({ message: t('settings.resetDone'), tone: 'success' })
    } catch (error) {
      toast({ message: error instanceof Error ? error.message : t('toast.error'), tone: 'error' })
    } finally {
      setReady(true)
    }
  }, [hydrate, toast, t])

  const clearLogs = useCallback(async () => {
    try {
      if (onlineRef.current) await api.clearLogs()
    } catch {
      /* clearing locally is still useful */
    }
    await db.clearLogs()
    setLogs([])
    toast({ message: t('logs.cleared'), tone: 'success' })
  }, [toast, t])

  const updateSite = useCallback(
    async (patch: {
      name?: string
      capacity?: number
      monthlyRate?: number
      rateCar?: number
      rateSuv?: number
      rateBike?: number
      rateEv?: number
      upiId?: string
      upiName?: string
      remindersEnabled?: boolean
      reminderDays?: number
      whatsappTemplate?: string
      whatsappLang?: string
    }) => {
      try {
        const { site } = await api.updateSite(patch)
        update({
          siteName: site.name,
          capacity: site.capacity,
          monthlyRate: site.monthlyRate,
          rateCar: site.rateCar ?? 1800,
          rateSuv: site.rateSuv ?? 1800,
          rateBike: site.rateBike ?? 1200,
          rateEv: site.rateEv ?? 1800,
          upiId: site.upiId ?? '',
          upiName: site.upiName ?? '',
          remindersEnabled: site.remindersEnabled ?? false,
          reminderDays: site.reminderDays ?? 3,
          whatsappTemplate: site.whatsappTemplate ?? '',
          whatsappLang: site.whatsappLang ?? 'en',
          whatsappConfigured: site.whatsappConfigured ?? false,
        })
        return true
      } catch (error) {
        toast({
          message: error instanceof Error ? error.message : t('toast.error'),
          tone: error instanceof ApiError && error.status === 0 ? 'warning' : 'error',
        })
        return false
      }
    },
    [update, toast, t],
  )

  const markReminder = useCallback(
    async (
      passId: string,
      message?: string,
      options?: { channel?: ReminderRecord['channel']; status?: ReminderRecord['status']; reminderType?: string },
    ) => {
      const pass = passes.find((item) => item.id === passId)
      if (!pass) throw new Error('Pass not found')
      const { reminder } = await api.markReminder(passId, {
        message,
        channel: options?.channel ?? 'manual',
        status: options?.status ?? 'sent',
        reminderType: options?.reminderType ?? 'expiring',
      })
      setReminders((prev) => [
        reminder,
        ...prev.filter(
          (item) =>
            !(
              item.passId === reminder.passId &&
              item.endDate === reminder.endDate &&
              (item.reminderType ?? 'expiring') === (reminder.reminderType ?? 'expiring')
            ),
        ),
      ])
    },
    [passes],
  )

  const runReminders = useCallback(async () => {
    const result = await api.runReminders()
    try {
      await hydrate()
    } catch {
      /* show the summary even if the refresh fails */
    }
    return result
  }, [hydrate])

  useEffect(() => {
    const onOnline = () => setBrowserOnline(true)
    const onOffline = () => setBrowserOnline(false)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  useEffect(() => {
    if (!browserOnline || settings.simulateOffline || serverReachable) return
    let cancelled = false
    const probe = async () => {
      try {
        await api.health()
        if (!cancelled) setServerReachable(true)
      } catch {
        /* stay offline until the API responds again */
      }
    }
    void probe()
    const timer = window.setInterval(() => void probe(), 10_000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [browserOnline, settings.simulateOffline, serverReachable])

  const bootedKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!userId || !hasToken()) return
    const bootKey = `${userId}:${permissionFingerprint}`
    if (bootedKeyRef.current === bootKey) return
    bootedKeyRef.current = bootKey
    setReady(false)
    void (async () => {
      let cachedPasses: Pass[] = []
      let cachedScans: ScanEvent[] = []
      let cachedWalkins: WalkIn[] = []
      let cachedLogs: AuditLog[] = []
      let cachedPayments: LedgerPayment[] = []
      let cachedReminders: ReminderRecord[] = []
      let cacheAvailable = false
      try {
        const [passesCache, scansCache, walkinsCache, logsCache, paymentsCache, remindersCache, snapshot] =
          await Promise.all([
            db.getPasses(),
            db.getScans(),
            db.getWalkIns(),
            db.getLogs(),
            db.getPayments(),
            db.getMeta<ReminderRecord[]>('reminders'),
            db.getMeta<{ permissions: string }>('snapshot'),
          ])
        if (snapshot?.permissions === permissionFingerprint) {
          cachedPasses = can('passes') || can('managePasses') || can('scan') || can('parked') || can('history') || can('dashboard') || can('revenue') || can('reports')
            ? passesCache
            : []
          cachedScans = can('scan') || can('parked') || can('history') || can('dashboard') || can('revenue') || can('reports')
            ? scansCache
            : []
          cachedWalkins = can('walkin') || can('parked') || can('history') || can('dashboard') || can('revenue') || can('reports')
            ? walkinsCache
            : []
          cachedLogs = can('employees') || can('dashboard') || can('revenue') || can('reports') ? logsCache : []
          cachedPayments = can('dashboard') || can('revenue') || can('reports') ? paymentsCache : []
          cachedReminders = can('passes') || can('managePasses') || can('dashboard') ? remindersCache ?? [] : []
          cacheAvailable = true
        }
      } catch {
        /* cache unavailable — the server copy must load before scanning is enabled */
      }
      passesRef.current = cachedPasses
      scansRef.current = sortByAtDesc(cachedScans)
      walkinsRef.current = sortByAtDesc(cachedWalkins)
      logsRef.current = sortByAtDesc(cachedLogs)
      paymentsRef.current = [...cachedPayments].sort(
        (a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt),
      )

      let hydrated = false
      if (onlineRef.current && hasToken()) {
        try {
          await hydrate()
          hydrated = true
        } catch {
          /* offline start — cached data is displayed */
        }
      }
      if (!hydrated && cacheAvailable) {
        setPasses(cachedPasses)
        setScans(scansRef.current)
        setWalkins(walkinsRef.current)
        setLogs(logsRef.current)
        setPayments(cachedPayments)
        setReminders(cachedReminders)
        setReady(true)
      } else if (!hydrated) {
        setBootError(true)
      }
    })()
  }, [hydrate, userId, permissionFingerprint, can])

  // Pull fresh data and flush the offline queue whenever connectivity returns.
  const prevOnline = useRef(online)
  useEffect(() => {
    const wasOnline = prevOnline.current
    prevOnline.current = online
    if (wasOnline && !online) {
      toast({ message: t('toast.offline'), tone: 'warning' })
    }
    if (!wasOnline && online) {
      toast({ message: t('toast.online'), tone: 'info' })
      void (async () => {
        try {
          if (pendingRef.current === 0) await hydrate()
          await syncNow(false)
          await hydrate()
        } catch {
          /* queue remains cached and will retry later */
        }
      })()
    }
  }, [online, toast, t, syncNow, hydrate])

  const stats: SiteStats = useMemo(() => {
    const now = new Date()
    const todayKey = now.toDateString()
    const activePasses = passes.filter((p) => passStatus(p, now) !== 'expired').length
    const expiringCount = passes.filter((p) => passStatus(p, now) === 'expiring').length
    const expiredCount = passes.length - activePasses
    const walkinsToday = walkins.filter((w) => new Date(w.at).toDateString() === todayKey)
    const pendingWalkinPayments: LedgerPayment[] = walkins
      .filter((walkin) => !walkin.synced && walkin.amount > 0)
      .map((walkin) => ({
        id: `pending_${walkin.id}`,
        sourceType: 'walkin',
        sourceId: walkin.id,
        entryType: 'payment',
        amount: walkin.amount,
        paymentMode: walkin.paymentMode ?? 'cash',
        transactionId: walkin.transactionId,
        collectedBy: walkin.collectedBy,
        collectedByUsername: walkin.collectedByUsername,
        occurredAt: walkin.at,
        capturedAt: walkin.at,
        receivedAt: walkin.receivedAt ?? walkin.at,
        origin: 'offline_sync',
        customerName: walkin.name,
        phone: walkin.phone,
        vehicle: walkin.vehicle,
        vehicleType: walkin.vehicleType,
        photo: walkin.photo,
      }))
    const allPaymentRecords = buildPaymentRecords([...payments, ...pendingWalkinPayments])
    const todayPayments = allPaymentRecords.filter((item) => new Date(item.at).toDateString() === todayKey)

    let todayCashRevenue = 0
    let todayOnlineRevenue = 0
    let todayCashCount = 0
    let todayOnlineCount = 0
    for (const item of todayPayments) {
      if (item.paymentMode === 'cash') {
        todayCashRevenue += item.amount
        todayCashCount += 1
      } else {
        todayOnlineRevenue += item.amount
        todayOnlineCount += 1
      }
    }

    const todayRevenue = todayCashRevenue + todayOnlineRevenue
    const todayEntries =
      scans.filter((s) => new Date(s.at).toDateString() === todayKey && s.direction === 'IN').length +
      walkinsToday.length

    return {
      activePasses,
      expiring: expiringCount,
      expired: expiredCount,
      parked: 0,
      walkinsToday: walkinsToday.length,
      capacity: settings.capacity,
      occupied: 0,
      occupancyPct: 0,
      todayRevenue,
      todayCashRevenue,
      todayOnlineRevenue,
      todayCashCount,
      todayOnlineCount,
      todayPayments,
      todayEntries,
      pending: pendingCount,
      totalPasses: passes.length,
      totalRevenue: payments.reduce((sum, payment) => sum + payment.amount, 0),
    }
  }, [passes, walkins, scans, payments, pendingCount, settings.capacity])

  const parked = useMemo<ParkedItem[]>(() => {
    const latest = new Map<string, ScanEvent>()
    for (const event of scans) {
      if (!event.passId || event.direction === 'DENIED') continue
      if (!latest.has(event.passId)) latest.set(event.passId, event)
    }
    const items: ParkedItem[] = []
    for (const pass of passes) {
      const last = latest.get(pass.id)
      if (last?.direction === 'IN') items.push({ pass, since: last.at })
    }
    return items.sort((a, b) => new Date(b.since).getTime() - new Date(a.since).getTime())
  }, [passes, scans])

  const expiring = useMemo(() => {
    const now = new Date()
    return passes
      .filter((p) => passStatus(p, now) === 'expiring')
      .sort((a, b) => new Date(a.endDate).getTime() - new Date(b.endDate).getTime())
  }, [passes])

  const occupancy = Math.min(100, Math.round(((parked.length + stats.walkinsToday) / Math.max(1, settings.capacity)) * 100))
  const finalStats: SiteStats = { ...stats, parked: parked.length, occupied: parked.length + stats.walkinsToday, occupancyPct: occupancy }

  const value = useMemo<DataContextValue>(
    () => ({
      ready,
      bootError,
      retryBoot,
      passes,
      scans,
      walkins,
      logs,
      payments,
      reminders,
      parked,
      expiring,
      stats: finalStats,
      pendingCount,
      online,
      syncing,
      lastSync,
      findPass,
      scan,
      createPass,
      updatePass,
      renewPass,
      collectPassPayment,
      refundPassAdvance,
      deletePass,
      deleteWrongPayment,
      editWrongPayment,
      addWalkIn,
      updateSite,
      markReminder,
      runReminders,
      syncNow,
      refresh,
      reset,
      clearLogs,
    }),
    [
      ready, bootError, retryBoot, passes, scans, walkins, logs, payments, reminders, parked, expiring, finalStats, pendingCount, online, syncing, lastSync,
      findPass, scan, createPass, updatePass, renewPass, collectPassPayment, refundPassAdvance, deletePass, deleteWrongPayment, editWrongPayment, addWalkIn, updateSite, markReminder, runReminders, syncNow,
      refresh, reset, clearLogs,
    ],
  )

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>
}

export function useData(): DataContextValue {
  const context = useContext(DataContext)
  if (!context) throw new Error('useData must be used inside DataProvider')
  return context
}
