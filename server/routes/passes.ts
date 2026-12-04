import { randomInt } from 'node:crypto'
import { Router } from 'express'
import { renewMonthEndAndPrice, uid } from '../../src/lib/utils'
import { authenticate, requirePermission } from '../auth'
import { appendLog } from '../log'
import { parsePassBody } from '../parsers'
import { applyAuthoritativePassTerms, vehicleMonthlyRate } from '../pricing'
import {
  deletePass,
  findActivePassByPhone,
  findActivePassByVehicle,
  findPaymentBySource,
  getPass,
  getSite,
  inTransaction,
  insertPayment,
  listPasses,
  tokenExists,
  upsertPass,
  type PaymentRecord,
} from '../repository'
import { asObject, fail, num, oneOf, optionalStr, str } from '../validate'

const router = Router()
router.use(authenticate)

function generateToken(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  for (let attempt = 0; attempt < 20; attempt += 1) {
    let out = ''
    for (let i = 0; i < 6; i += 1) out += alphabet[randomInt(0, alphabet.length)]
    const token = `PRKP-${out}`
    if (!tokenExists(token)) return token
  }
  throw new Error('Could not allocate a unique pass code')
}

function paymentForPass(pass: ReturnType<typeof applyAuthoritativePassTerms>, userId: string, now: string): PaymentRecord | null {
  const paid = pass.paidAmount ?? pass.amount
  if (paid <= 0) return null
  return insertPayment({
    id: uid('pay_'),
    passId: pass.id,
    sourceType: 'pass',
    sourceId: pass.id,
    entryType: 'payment',
    amountMinor: Math.round(paid * 100),
    paymentMode: pass.paymentMode ?? 'cash',
    transactionId: pass.transactionId,
    collectedBy: pass.collectedBy,
    collectedByUsername: pass.collectedByUsername,
    collectedByUserId: userId,
    occurredAt: now,
    capturedAt: now,
    receivedAt: now,
    origin: 'server',
  })
}

router.get('/', requirePermission('passes', 'managePasses', 'scan', 'parked', 'history', 'dashboard', 'revenue', 'reports'), (_req, res) => {
  res.json({ passes: listPasses() })
})

router.post('/', requirePermission('managePasses'), (req, res) => {
  const body = asObject(req.body)
  const paymentReceived = body.paymentReceived !== false
  const pricingMode = body.pricingMode === 'fixed' ? 'fixed' : 'prorated'
  const requestedPaid =
    body.paidAmount !== undefined ? num(body.paidAmount, 'Amount received', { min: 0, max: 10_000_000 }) : undefined
  const pass = parsePassBody(body)
  const now = new Date().toISOString()
  if (!pass.token) pass.token = generateToken()
  else if (tokenExists(pass.token)) fail(409, 'Pass code already in use')
  pass.createdAt = now
  pass.updatedAt = now
  pass.collectedBy = req.user!.name
  pass.collectedByUsername = req.user!.username
  applyAuthoritativePassTerms(pass, vehicleMonthlyRate(getSite(), pass.vehicleType), pricingMode)

  if (!paymentReceived || requestedPaid === 0) {
    pass.paymentStatus = pass.amount > 0 ? 'pending' : 'paid'
    pass.paidAmount = 0
    pass.transactionId = undefined
  } else {
    const paid = requestedPaid !== undefined ? requestedPaid : pass.amount
    pass.paidAmount = Math.round(paid * 100) / 100
    pass.paymentStatus = pass.paidAmount >= pass.amount ? 'paid' : 'partial'
  }

  const hasPaidNow = (pass.paidAmount ?? 0) > 0

  const result = inTransaction(() => {
    const dupPhone = findActivePassByPhone(pass.phone)
    if (dupPhone) fail(409, `An active pass already exists for phone number ${pass.phone} (Pass: ${dupPhone.token})`)
    const dupVehicle = findActivePassByVehicle(pass.vehicle)
    if (dupVehicle) fail(409, `An active pass already exists for vehicle ${pass.vehicle} (Pass: ${dupVehicle.token})`)

    upsertPass(pass)
    const payment = hasPaidNow ? paymentForPass(pass, req.user!.id, now) : null
    appendLog(
      'pass',
      hasPaidNow
        ? `New ${pass.plan.replace('_', ' ')} pass · ${pass.name} · ${pass.vehicle} · ₹${pass.paidAmount}/${pass.amount} (${pass.paymentMode})`
        : `New ${pass.plan.replace('_', ' ')} pass · ${pass.name} · ${pass.vehicle} · ₹${pass.amount} (Payment Pending)`,
      hasPaidNow ? 'success' : 'info',
      {
        passId: pass.id,
        amount: pass.amount,
        paidAmount: pass.paidAmount,
        paymentStatus: pass.paymentStatus,
        payment: hasPaidNow ? pass.paymentMode : 'pending',
        collectedBy: pass.collectedBy,
        collectedByUsername: pass.collectedByUsername,
      },
    )
    return { pass, payment }
  })

  res.status(201).json(result)
})

router.post('/:id/renew', requirePermission('managePasses'), (req, res) => {
  const existing = getPass(req.params.id)
  if (!existing) fail(404, 'Pass not found')
  const body = asObject(req.body)
  const renewalId = str(body.renewalId, 'Renewal id', { min: 8, max: 80 })
  if (!/^renew_[a-z0-9_-]+$/i.test(renewalId)) fail(400, 'Invalid renewal id')

  const result = inTransaction(() => {
    const priorPayment = findPaymentBySource('renewal', renewalId)
    if (priorPayment) {
      if (priorPayment.passId !== existing.id) fail(409, 'Renewal id was already used for another pass')
      return { pass: getPass(existing.id)!, payment: priorPayment, duplicate: true }
    }

    const parsed = parsePassBody(body, existing)
    const now = new Date().toISOString()
    const rate = vehicleMonthlyRate(getSite(), existing.vehicleType)
    const { end, price } = renewMonthEndAndPrice(existing.endDate, new Date(now), rate)
    const existingCredit = Math.max(0, Math.round(((existing.paidAmount ?? existing.amount) - existing.amount) * 100) / 100)
    const netPayable = Math.max(0, Math.round((price - existingCredit) * 100) / 100)
    const paymentReceived = body.paymentReceived !== false
    const requestedPaid =
      body.paidAmount !== undefined ? num(body.paidAmount, 'Amount received', { min: 0, max: 10_000_000 }) : undefined
    const paidNow = !paymentReceived ? 0 : requestedPaid !== undefined ? Math.round(requestedPaid * 100) / 100 : netPayable

    const nextAmount = existing.amount + price
    const nextPaid = Math.round(((existing.paidAmount ?? existing.amount) + paidNow) * 100) / 100
    const pass = {
      ...existing,
      plan: parsed.plan,
      endDate: end.toISOString(),
      amount: nextAmount,
      paidAmount: nextPaid,
      paymentStatus: (nextPaid >= nextAmount ? 'paid' : nextPaid > 0 ? 'partial' : 'pending') as 'paid' | 'partial' | 'pending',
      paymentMode: parsed.paymentMode,
      transactionId: paidNow > 0 ? parsed.transactionId : existing.transactionId,
      updatedAt: now,
    }
    upsertPass(pass)
    const payment =
      paidNow > 0
        ? insertPayment({
            id: uid('pay_'),
            passId: pass.id,
            sourceType: 'renewal',
            sourceId: renewalId,
            entryType: 'payment',
            amountMinor: Math.round(paidNow * 100),
            paymentMode: pass.paymentMode ?? 'cash',
            transactionId: pass.transactionId,
            collectedBy: req.user!.name,
            collectedByUsername: req.user!.username,
            collectedByUserId: req.user!.id,
            occurredAt: now,
            capturedAt: now,
            receivedAt: now,
            origin: 'server',
          })
        : null
    appendLog(
      'pass',
      existingCredit > 0
        ? `Renewed ${pass.name} · ${pass.vehicle} · monthly · ₹${price} (₹${existingCredit} advance adjusted, paid ₹${paidNow})`
        : `Renewed ${pass.name} · ${pass.vehicle} · monthly · ₹${paidNow} (${pass.paymentMode})`,
      'success',
      {
        passId: pass.id,
        renewalId,
        amount: paidNow,
        renewalPrice: price,
        advanceAdjusted: existingCredit,
        payment: paidNow > 0 ? pass.paymentMode : 'advance',
        collectedBy: req.user!.name,
        collectedByUsername: req.user!.username,
      },
    )
    return { pass, payment, duplicate: false }
  })

  res.json(result)
})

router.post('/:id/collect-payment', requirePermission('managePasses'), (req, res) => {
  const existing = getPass(req.params.id)
  if (!existing) fail(404, 'Pass not found')

  const body = asObject(req.body)
  const currentPaid = existing.paidAmount ?? existing.amount
  const dueAmount = Math.max(0, Math.round((existing.amount - currentPaid) * 100) / 100)
  if (dueAmount <= 0) {
    fail(409, 'This pass has no pending due amount')
  }

  const amount = num(body.amount, 'Amount', { min: 1, max: dueAmount })
  const paymentMode = oneOf(body.paymentMode ?? 'cash', 'Payment mode', ['cash', 'upi', 'card'] as const)
  const transactionId = optionalStr(body.transactionId, 'Transaction ID', 80)
  const note = optionalStr(body.note, 'Note', 200)
  const now = new Date().toISOString()

  const result = inTransaction(() => {
    const fresh = getPass(existing.id)
    if (!fresh) fail(404, 'Pass not found')
    const freshPaid = fresh.paidAmount ?? fresh.amount
    const freshDue = Math.max(0, Math.round((fresh.amount - freshPaid) * 100) / 100)
    if (amount > freshDue) {
      fail(409, `Amount exceeds remaining due (₹${freshDue})`)
    }

    const nextPaid = Math.min(fresh.amount, Math.round((freshPaid + amount) * 100) / 100)
    const nextStatus: 'paid' | 'partial' | 'pending' = nextPaid >= fresh.amount ? 'paid' : nextPaid > 0 ? 'partial' : 'pending'
    const updatedPass = {
      ...fresh,
      paidAmount: nextPaid,
      paymentStatus: nextStatus,
      paymentMode,
      transactionId: transactionId ?? fresh.transactionId,
      updatedAt: now,
    }
    upsertPass(updatedPass)

    const payment = insertPayment({
      id: uid('pay_'),
      passId: fresh.id,
      sourceType: 'pass',
      sourceId: `due_${fresh.id}_${uid('')}`,
      entryType: 'payment',
      amountMinor: Math.round(amount * 100),
      paymentMode,
      transactionId,
      collectedBy: req.user!.name,
      collectedByUsername: req.user!.username,
      collectedByUserId: req.user!.id,
      occurredAt: now,
      capturedAt: now,
      receivedAt: now,
      origin: 'server',
      note: note ?? 'Due payment collected',
    })

    appendLog(
      'pass',
      `Collected due ₹${amount} · ${fresh.name} · ${fresh.vehicle} (${paymentMode})`,
      'success',
      {
        passId: fresh.id,
        amount,
        paidAmount: nextPaid,
        dueRemaining: Math.max(0, fresh.amount - nextPaid),
        payment: paymentMode,
        collectedBy: req.user!.name,
        collectedByUsername: req.user!.username,
      },
    )

    return { pass: updatedPass, payment }
  })

  res.json(result)
})

router.post('/:id/refund-advance', requirePermission('managePasses'), (req, res) => {
  const existing = getPass(req.params.id)
  if (!existing) fail(404, 'Pass not found')

  const body = asObject(req.body)
  const currentPaid = existing.paidAmount ?? existing.amount
  const advance = Math.max(0, Math.round((currentPaid - existing.amount) * 100) / 100)
  if (advance <= 0) {
    fail(409, 'This pass has no advance/jama balance to refund')
  }

  const amount = num(body.amount, 'Refund amount', { min: 1, max: advance })
  const paymentMode = oneOf(body.paymentMode ?? 'cash', 'Payment mode', ['cash', 'upi', 'card'] as const)
  const note = optionalStr(body.note, 'Note', 200)
  const now = new Date().toISOString()

  const result = inTransaction(() => {
    const fresh = getPass(existing.id)
    if (!fresh) fail(404, 'Pass not found')
    const freshPaid = fresh.paidAmount ?? fresh.amount
    const freshAdvance = Math.max(0, Math.round((freshPaid - fresh.amount) * 100) / 100)
    if (amount > freshAdvance) {
      fail(409, `Refund amount exceeds available advance (₹${freshAdvance})`)
    }

    const nextPaid = Math.round((freshPaid - amount) * 100) / 100
    const nextStatus: 'paid' | 'partial' | 'pending' =
      nextPaid >= fresh.amount ? 'paid' : nextPaid > 0 ? 'partial' : 'pending'
    const updatedPass = {
      ...fresh,
      paidAmount: nextPaid,
      paymentStatus: nextStatus,
      updatedAt: now,
    }
    upsertPass(updatedPass)

    const payment = insertPayment({
      id: uid('ref_'),
      passId: fresh.id,
      sourceType: 'adjustment',
      sourceId: `refund_${fresh.id}_${uid('')}`,
      entryType: 'reversal',
      amountMinor: -Math.round(amount * 100),
      paymentMode,
      collectedBy: req.user!.name,
      collectedByUsername: req.user!.username,
      collectedByUserId: req.user!.id,
      occurredAt: now,
      capturedAt: now,
      receivedAt: now,
      origin: 'server',
      note: note ?? 'Advance/Jama refunded to member',
    })

    appendLog(
      'pass',
      `Refunded Jama ₹${amount} · ${fresh.name} · ${fresh.vehicle} (${paymentMode})`,
      'info',
      {
        passId: fresh.id,
        refundAmount: amount,
        remainingAdvance: Math.max(0, nextPaid - fresh.amount),
        payment: paymentMode,
        refundedBy: req.user!.name,
        refundedByUsername: req.user!.username,
      },
    )

    return { pass: updatedPass, payment }
  })

  res.json(result)
})

router.patch('/:id', requirePermission('editDeleteModify'), (req, res) => {
  const existing = getPass(req.params.id)
  if (!existing) fail(404, 'Pass not found')

  const pass = parsePassBody(asObject(req.body), existing)
  pass.plan = existing.plan
  pass.startDate = existing.startDate
  pass.endDate = existing.endDate
  pass.amount = existing.amount
  pass.paymentStatus = existing.paymentStatus
  pass.paidAmount = existing.paidAmount
  pass.paymentMode = existing.paymentMode
  pass.transactionId = existing.transactionId
  pass.createdAt = existing.createdAt
  pass.collectedBy = existing.collectedBy
  pass.collectedByUsername = existing.collectedByUsername
  if (pass.token !== existing.token && tokenExists(pass.token, existing.id)) fail(409, 'Pass code already in use')

  inTransaction(() => {
    const dupPhone = findActivePassByPhone(pass.phone, existing.id)
    if (dupPhone) fail(409, `An active pass already exists for phone number ${pass.phone} (Pass: ${dupPhone.token})`)
    const dupVehicle = findActivePassByVehicle(pass.vehicle, existing.id)
    if (dupVehicle) fail(409, `An active pass already exists for vehicle ${pass.vehicle} (Pass: ${dupVehicle.token})`)
    upsertPass(pass)
    appendLog('pass', `Pass updated · ${pass.name} · ${pass.vehicle}`, 'info', {
      passId: pass.id,
      updatedBy: req.user!.username,
    })
  })

  res.json({ pass })
})

router.delete('/:id', requirePermission('editDeleteModify'), (req, res) => {
  const pass = getPass(req.params.id)
  if (!pass) fail(404, 'Pass not found')
  inTransaction(() => {
    if (!deletePass(pass.id)) fail(404, 'Pass not found')
    appendLog('pass', `Pass deleted · ${pass.name} · ${pass.vehicle}`, 'warn', {
      passId: pass.id,
      deletedBy: req.user!.username,
    })
  })
  res.json({ ok: true })
})

export default router
