import type {
  AuditLog,
  LedgerPayment,
  Pass,
  ReminderChannel,
  ReminderRecord,
  ReminderRunResult,
  ReminderStatus,
  Role,
  ScanEvent,
  ScanFeedback,
  StaffPermissions,
  WalkIn,
} from '@/types'

export const API_BASE = (import.meta.env.VITE_API_URL ?? '/api').replace(/\/$/, '')
const TOKEN_KEY = 'parkpro.token.v1'

export interface ApiUser {
  id: string
  username: string
  role: Role
  name: string
  permissions: StaffPermissions
}

export interface EmployeeMonthSummary {
  totalMinutes: number
  totalHours: number
  hourlyRate?: number
  standardHours?: number
  calculatedSalary: number
  leaveDeduction: number
  totalLeaves: number
  pendingLeaves: number
  daysWorked: number
  daysInMonth: number
  sessionsCount: number
  isOnline: boolean
  lastLoginAt?: string
  lastLogoutAt?: string
}

export interface EmployeeSession {
  id: string
  userId: string
  loginAt: string
  logoutAt?: string
  durationMinutes: number
  status: 'active' | 'completed'
  notes?: string
}

export interface EmployeeLeave {
  id: string
  userId: string
  leaveDate: string
  leaveType: 'full' | 'half'
  status: 'pending' | 'approved' | 'rejected'
  reason?: string
  createdBy?: string
  reviewedBy?: string
  reviewedAt?: string
  createdAt: string
}

export interface PendingLeaveRequest extends EmployeeLeave {
  employeeName: string
  employeeUsername: string
}

export interface StaffMember {
  id: string
  username: string
  name: string
  role: 'staff'
  active: boolean
  permissions: StaffPermissions
  hourlyRate: number
  monthlySalary: number
  createdAt: string
  monthSummary?: EmployeeMonthSummary
}

export interface EmployeeDetailsResponse {
  month: string
  employee: StaffMember
  sessions: EmployeeSession[]
  leaves: EmployeeLeave[]
  summary: EmployeeMonthSummary
}

export interface SitePayload {
  name: string
  capacity: number
  monthlyRate: number
  rateCar: number
  rateSuv: number
  rateBike: number
  rateEv: number
  upiId: string
  upiName: string
  remindersEnabled: boolean
  reminderDays: number
  whatsappTemplate: string
  whatsappLang: string
  whatsappConfigured: boolean
}

export interface AuthResponse {
  token: string
  user: ApiUser
}

export interface BootstrapPayload {
  site: SitePayload
  user?: ApiUser
  passes: Pass[]
  scans: ScanEvent[]
  walkins: WalkIn[]
  logs: AuditLog[]
  reminders?: ReminderRecord[]
  payments?: LedgerPayment[]
  at: string
}

export interface ScanResponse {
  outcome: ScanFeedback['outcome']
  direction: ScanFeedback['direction']
  at: string
  message?: string
  event: ScanEvent
  pass?: Pass
  daysLeft?: number
  notFound?: boolean
}

export interface LoginSecurityEvent {
  id: string
  username: string
  userId?: string
  outcome: 'success' | 'failed' | 'locked'
  ip?: string
  at: string
}

export interface LoginSecuritySummary {
  totalFailed: number
  lockedAccounts: {
    accountKey: string
    failedCount: number
    lockedUntil: string
    lastIp?: string
  }[]
  recentSuccess: LoginSecurityEvent[]
  recentFailed: LoginSecurityEvent[]
  lockoutHistory: LoginSecurityEvent[]
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly lockedUntil?: string,
    readonly remainingSeconds?: number,
  ) {
    super(message)
  }
}

function readStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? sessionStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

let token: string | null = readStoredToken()

export function hasToken(): boolean {
  return Boolean(token)
}

export function setToken(value: string, remember: boolean): void {
  token = value
  try {
    if (remember) {
      localStorage.setItem(TOKEN_KEY, value)
      sessionStorage.removeItem(TOKEN_KEY)
    } else {
      sessionStorage.setItem(TOKEN_KEY, value)
      localStorage.removeItem(TOKEN_KEY)
    }
  } catch {
    /* storage blocked — the in-memory token still works for this tab */
  }
}

export function clearToken(): void {
  token = null
  try {
    localStorage.removeItem(TOKEN_KEY)
    sessionStorage.removeItem(TOKEN_KEY)
  } catch {
    /* ignore */
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body) headers.set('Content-Type', 'application/json')
  if (token) headers.set('Authorization', `Bearer ${token}`)

  let response: Response
  const controller = new AbortController()
  const timeout = globalThis.setTimeout(() => controller.abort(), 20_000)
  try {
    response = await fetch(`${API_BASE}${path}`, { ...init, headers, signal: controller.signal })
  } catch {
    if (controller.signal.aborted) {
      throw new ApiError(0, 'The server took too long to respond. Please retry.')
    }
    throw new ApiError(0, 'Cannot reach the server. Check your connection.')
  } finally {
    globalThis.clearTimeout(timeout)
  }

  if (response.status === 401 && token) {
    clearToken()
    window.dispatchEvent(new Event('parkpro:unauthorized'))
  }

  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as {
      error?: string
      lockedUntil?: string
      remainingSeconds?: number
    } | null
    throw new ApiError(
      response.status,
      data?.error ?? `Request failed (${response.status})`,
      data?.lockedUntil,
      data?.remainingSeconds,
    )
  }

  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export const api = {
  health: () => request<{ ok: boolean; demoLogin: boolean; uptime: number }>('/health'),

  login: (username: string, password: string) =>
    request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  loginSecurity: () => request<LoginSecuritySummary>('/auth/security'),

  demoLogin: (role: Role) =>
    request<AuthResponse>('/auth/demo', {
      method: 'POST',
      body: JSON.stringify({ role }),
    }),

  logout: () => request<{ ok: true }>('/auth/logout', { method: 'POST' }),

  me: () => request<{ user: ApiUser }>('/auth/me'),

  unlock: (password: string) =>
    request<{ ok: true }>('/auth/unlock', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  eventTicket: () => request<{ ticket: string; expiresIn: number }>('/events/ticket', { method: 'POST' }),

  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: true; token: string }>('/auth/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  bootstrap: () => request<BootstrapPayload>('/bootstrap'),

  createPass: (pass: Pass & { paymentReceived?: boolean; pricingMode?: 'prorated' | 'fixed' }) =>
    request<{ pass: Pass; payment: LedgerPayment | null }>('/passes', { method: 'POST', body: JSON.stringify(pass) }),

  updatePass: (pass: Pass) =>
    request<{ pass: Pass }>(`/passes/${encodeURIComponent(pass.id)}`, {
      method: 'PATCH',
      body: JSON.stringify(pass),
    }),

  renewPass: (
    id: string,
    payload: {
      renewalId: string
      plan: Pass['plan']
      paymentMode: Pass['paymentMode']
      transactionId?: string
      paidAmount?: number
      paymentReceived?: boolean
    },
  ) =>
    request<{ pass: Pass; payment: LedgerPayment | null }>(`/passes/${encodeURIComponent(id)}/renew`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  collectPassPayment: (
    id: string,
    payload: { amount: number; paymentMode: Pass['paymentMode']; transactionId?: string; note?: string },
  ) =>
    request<{ pass: Pass; payment: LedgerPayment }>(`/passes/${encodeURIComponent(id)}/collect-payment`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  refundPassAdvance: (
    id: string,
    payload: { amount: number; paymentMode: Pass['paymentMode']; note?: string },
  ) =>
    request<{ pass: Pass; payment: LedgerPayment | null }>(`/passes/${encodeURIComponent(id)}/refund-advance`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deletePass: (id: string) => request<{ ok: true }>(`/passes/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  deletePayment: (id: string) =>
    request<{
      ok: true
      reversal: LedgerPayment | null
      deletedWalkInId?: string
      deletedPassId?: string
      updatedPass?: Pass
    }>(`/payments/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  editPayment: (
    id: string,
    payload: {
      amount: number
      paymentMode: Pass['paymentMode']
      transactionId?: string
      name?: string
      phone?: string
      vehicle?: string
    },
  ) =>
    request<{
      ok: true
      reversal: LedgerPayment | null
      payment: LedgerPayment | null
      updatedWalkIn?: WalkIn
      updatedPass?: Pass
    }>(`/payments/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  scan: (text: string, source: 'camera' | 'manual', eventId?: string) =>
    request<ScanResponse>('/scans/scan', { method: 'POST', body: JSON.stringify({ text, source, eventId }) }),

  createWalkIn: (walkIn: WalkIn) =>
    request<{ walkin: WalkIn; payment: LedgerPayment | null }>('/walkins', { method: 'POST', body: JSON.stringify(walkIn) }),

  clearLogs: () => request<{ ok: true }>('/logs', { method: 'DELETE' }),

  updateSite: (patch: Partial<SitePayload>) =>
    request<{ site: SitePayload }>('/site', { method: 'PATCH', body: JSON.stringify(patch) }),

  listReminders: () => request<{ reminders: ReminderRecord[] }>('/reminders'),

  markReminder: (
    passId: string,
    payload: {
      message?: string
      channel?: ReminderChannel
      status?: ReminderStatus
      reminderType?: string
    },
  ) =>
    request<{ reminder: ReminderRecord }>(`/reminders/${encodeURIComponent(passId)}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runReminders: () => request<ReminderRunResult>('/reminders/run', { method: 'POST' }),

  listStaff: (month?: string) =>
    request<{ staff: StaffMember[]; month: string; pendingRequests?: PendingLeaveRequest[] }>(
      month ? `/staff?month=${encodeURIComponent(month)}` : '/staff',
    ),

  getEmployeeDetails: (id: string, month?: string) =>
    request<EmployeeDetailsResponse>(
      month
        ? `/staff/${encodeURIComponent(id)}/details?month=${encodeURIComponent(month)}`
        : `/staff/${encodeURIComponent(id)}/details`,
    ),

  createStaff: (payload: {
    name: string
    username: string
    password: string
    monthlySalary?: number
    hourlyRate?: number
    permissions?: StaffPermissions
  }) =>
    request<{ staff: StaffMember }>('/staff', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  setStaffActive: (id: string, active: boolean) =>
    request<{ staff: StaffMember }>(`/staff/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    }),

  updateStaffPermissions: (id: string, permissions: StaffPermissions) =>
    request<{ staff: StaffMember }>(`/staff/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ permissions }),
    }),

  updateStaffMonthlySalary: (id: string, monthlySalary: number) =>
    request<{ staff: StaffMember }>(`/staff/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ monthlySalary }),
    }),

  setStaffPassword: (id: string, newPassword: string) =>
    request<{ ok: true }>(`/staff/${encodeURIComponent(id)}/password`, {
      method: 'PATCH',
      body: JSON.stringify({ newPassword }),
    }),

  addEmployeeLeave: (id: string, payload: { leaveDate: string; leaveType: 'full' | 'half'; reason?: string }) =>
    request<{ leave: EmployeeLeave }>(`/staff/${encodeURIComponent(id)}/leaves`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  reviewEmployeeLeave: (id: string, leaveId: string, status: 'approved' | 'rejected') =>
    request<{ leave: EmployeeLeave }>(`/staff/${encodeURIComponent(id)}/leaves/${encodeURIComponent(leaveId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  deleteEmployeeLeave: (id: string, leaveId: string) =>
    request<{ ok: true }>(`/staff/${encodeURIComponent(id)}/leaves/${encodeURIComponent(leaveId)}`, {
      method: 'DELETE',
    }),

  listMyLeaves: () => request<{ leaves: EmployeeLeave[] }>('/staff/my-leaves'),

  requestMyLeave: (payload: { leaveDate: string; leaveType: 'full' | 'half'; reason?: string }) =>
    request<{ leave: EmployeeLeave }>('/staff/my-leaves', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  cancelMyLeave: (leaveId: string) =>
    request<{ ok: true }>(`/staff/my-leaves/${encodeURIComponent(leaveId)}`, {
      method: 'DELETE',
    }),

  updateEmployeeSessionLogout: (id: string, sessionId: string, logoutAt: string) =>
    request<{ session: EmployeeSession }>(
      `/staff/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ logoutAt }),
      },
    ),

  sync: (payload: { scans: ScanEvent[]; walkins: WalkIn[] }) =>
    request<{ scans: number; walkins: number; at: string; reconciledScans?: ScanEvent[]; reconciledWalkins?: WalkIn[] }>('/sync', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resetDemo: () => request<{ ok: true }>('/demo/reset', { method: 'POST' }),
}
