import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const root = resolve('.')
const tempDir = mkdtempSync(join(tmpdir(), 'parkpro-integration-'))
const dbPath = join(tempDir, 'parkpro.db')
const ownerPassword = 'OwnerPass123!'
const staffPassword = 'StaffPass123!'

let child: ChildProcess | null = null
let baseUrl = ''
let serverOutput = ''

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not allocate a test port')))
        return
      }
      server.close((error) => (error ? reject(error) : resolvePort(address.port)))
    })
  })
}

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (child?.exitCode != null) throw new Error(`Server exited early:\n${serverOutput}`)
    try {
      const response = await fetch(`${baseUrl}/api/health`)
      if (response.status === 200) return
    } catch {}
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100))
  }
  throw new Error(`Server did not become healthy:\n${serverOutput}`)
}

async function api(path: string, options: { method?: string; token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {}
  if (options.token) headers.Authorization = `Bearer ${options.token}`
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await response.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {}
  return { response, data, text }
}

async function login(username: string, password: string): Promise<string> {
  const result = await api('/api/auth/login', { method: 'POST', body: { username, password } })
  assert.equal(result.response.status, 200, result.text)
  assert.ok(result.data.token)
  return result.data.token as string
}

test('production API security and financial regressions', { timeout: 60_000 }, async (t) => {
  const port = await freePort()
  baseUrl = `http://127.0.0.1:${port}`
  child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      DB_PATH: dbPath,
      JWT_SECRET: 'integration-test-secret-with-at-least-32-characters',
      DEMO_LOGIN: 'false',
      SEED_DEMO_DATA: 'false',
      SEED_ADMIN_PASSWORD: ownerPassword,
      SEED_STAFF_PASSWORD: staffPassword,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout?.on('data', (chunk) => { serverOutput += String(chunk) })
  child.stderr?.on('data', (chunk) => { serverOutput += String(chunk) })

  t.after(async () => {
    if (child && child.exitCode == null) {
      child.kill('SIGTERM')
      await new Promise<void>((resolveExit) => {
        const timer = setTimeout(() => {
          child?.kill('SIGKILL')
          resolveExit()
        }, 5_000)
        child?.once('exit', () => {
          clearTimeout(timer)
          resolveExit()
        })
      })
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  await waitForHealth()

  await t.test('health, static app, and production security headers', async () => {
    const health = await api('/api/health')
    assert.equal(health.response.status, 200)
    assert.equal(health.data.ok, true)
    assert.equal(health.data.database, 'ok')
    assert.equal(health.data.demoLogin, false)
    assert.match(health.response.headers.get('x-request-id') ?? '', /^[a-f0-9-]{36}$/)

    const home = await api('/')
    assert.equal(home.response.status, 200)
    assert.match(home.text, /<!doctype html>/i)
    assert.match(home.response.headers.get('content-security-policy') ?? '', /default-src 'self'/)
    assert.equal(home.response.headers.get('x-content-type-options'), 'nosniff')
  })

  await t.test('demo and unauthenticated access are closed', async () => {
    assert.equal((await api('/api/auth/demo', { method: 'POST', body: { role: 'owner' } })).response.status, 404)
    assert.equal((await api('/api/bootstrap')).response.status, 401)
    assert.equal((await api('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'wrong' } })).response.status, 401)
  })

  let ownerToken = ''
  await t.test('owner can sign in and staff cannot administer staff', async () => {
    ownerToken = await login('admin', ownerPassword)
    assert.equal((await api('/api/auth/me', { token: ownerToken })).response.status, 200)
    const staffToken = await login('staff', staffPassword)
    const attempted = await api('/api/staff', {
      method: 'POST',
      token: staffToken,
      body: { name: 'Escalation Attempt', username: 'escalation', password: 'Password123!', permissions: {} },
    })
    assert.equal(attempted.response.status, 403)
  })

  await t.test('password change and account disablement revoke sessions', async () => {
    const created = await api('/api/staff', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Regression Staff', username: 'regression.staff', password: staffPassword, permissions: {} },
    })
    assert.equal(created.response.status, 201, created.text)
    const staffId = created.data.staff.id as string
    const oldToken = await login('regression.staff', staffPassword)
    const changed = await api('/api/auth/password', {
      method: 'POST',
      token: oldToken,
      body: { currentPassword: staffPassword, newPassword: 'ChangedPass123!' },
    })
    assert.equal(changed.response.status, 200, changed.text)
    assert.equal((await api('/api/auth/me', { token: oldToken })).response.status, 401)
    const newToken = changed.data.token as string
    assert.equal((await api('/api/auth/me', { token: newToken })).response.status, 200)
    const disabled = await api(`/api/staff/${staffId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { active: false },
    })
    assert.equal(disabled.response.status, 200, disabled.text)
    assert.equal((await api('/api/auth/me', { token: newToken })).response.status, 401)
  })

  await t.test('pass pricing is authoritative and revenue survives deletion', async () => {
    const created = await api('/api/passes', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Ledger Test',
        phone: '9876543210',
        vehicle: 'GJ01AB1234',
        vehicleType: 'car',
        plan: 'monthly',
        startDate: new Date().toISOString(),
        endDate: '2099-12-31T00:00:00.000Z',
        amount: 1,
        paymentMode: 'cash',
      },
    })
    assert.equal(created.response.status, 201, created.text)
    const pass = created.data.pass
    assert.ok(pass.amount > 1)
    assert.notEqual(pass.endDate.slice(0, 4), '2099')
    assert.equal(pass.collectedBy, 'Bhavesh Poriya')
    assert.equal(created.data.payment.amount, pass.amount)

    const renewed = await api(`/api/passes/${pass.id}/renew`, {
      method: 'POST',
      token: ownerToken,
      body: { renewalId: 'renew_regression_1' },
    })
    assert.equal(renewed.response.status, 200, renewed.text)
    assert.equal(renewed.data.duplicate, false)
    const renewedAgain = await api(`/api/passes/${pass.id}/renew`, {
      method: 'POST',
      token: ownerToken,
      body: { renewalId: 'renew_regression_1' },
    })
    assert.equal(renewedAgain.response.status, 200, renewedAgain.text)
    assert.equal(renewedAgain.data.duplicate, true)
    assert.equal(renewedAgain.data.pass.amount, renewed.data.pass.amount)

    const beforeDelete = await api('/api/bootstrap', { token: ownerToken })
    const renewalPayments = beforeDelete.data.payments.filter((payment: any) => payment.sourceType === 'renewal')
    assert.equal(renewalPayments.length, 1)

    assert.equal((await api(`/api/passes/${pass.id}`, { method: 'DELETE', token: ownerToken })).response.status, 200)
    const afterDelete = await api('/api/bootstrap', { token: ownerToken })
    assert.equal(afterDelete.data.passes.some((item: any) => item.id === pass.id), false)
    assert.equal(afterDelete.data.payments.some((item: any) => item.passId === pass.id), true)
  })

  await t.test('payment ledger rejects update and delete', async () => {
    const bootstrap = await api('/api/bootstrap', { token: ownerToken })
    const paymentId = bootstrap.data.payments[0].id as string
    const database = new DatabaseSync(dbPath)
    try {
      assert.throws(() => database.prepare('UPDATE payments SET amount_minor = amount_minor + 1 WHERE id = ?').run(paymentId), /append-only/)
      assert.throws(() => database.prepare('DELETE FROM payments WHERE id = ?').run(paymentId), /append-only/)
    } finally {
      database.close()
    }
  })

  await t.test('offline walk-in sync is canonical and idempotent', async () => {
    const payload = {
      walkins: [{
        id: 'w_regression_sync',
        name: 'Offline Test',
        phone: '9876543211',
        vehicleType: 'car',
        amount: 50,
        paymentMode: 'cash',
        at: new Date().toISOString(),
      }],
    }
    const first = await api('/api/sync', { method: 'POST', token: ownerToken, body: payload })
    assert.equal(first.response.status, 200, first.text)
    assert.equal(first.data.reconciledWalkins[0].amount, 50)
    const second = await api('/api/sync', {
      method: 'POST',
      token: ownerToken,
      body: { walkins: [{ ...payload.walkins[0], amount: 999, paymentMode: 'upi' }] },
    })
    assert.equal(second.response.status, 200, second.text)
    assert.equal(second.data.reconciledWalkins[0].amount, 50)
    assert.equal(second.data.reconciledWalkins[0].paymentMode, 'cash')
    const bootstrap = await api('/api/bootstrap', { token: ownerToken })
    assert.equal(bootstrap.data.payments.filter((payment: any) => payment.sourceId === 'w_regression_sync').length, 1)
  })

  await t.test('invalid offline timestamps and forged audit logs are rejected', async () => {
    const invalid = await api('/api/sync', {
      method: 'POST',
      token: ownerToken,
      body: { walkins: [{ id: 'w_invalid_time', name: 'Invalid Time', phone: '9876543212', vehicleType: 'bike', amount: 40, at: '2000-01-01T00:00:00.000Z' }] },
    })
    assert.equal(invalid.response.status, 400)
    assert.equal((await api('/api/logs', {
      method: 'POST',
      token: ownerToken,
      body: { kind: 'system', message: 'Forged audit event', level: 'info' },
    })).response.status, 404)
  })

  await t.test('logout revokes the current session', async () => {
    assert.equal((await api('/api/auth/logout', { method: 'POST', token: ownerToken })).response.status, 200)
    assert.equal((await api('/api/auth/me', { token: ownerToken })).response.status, 401)
  })
})
