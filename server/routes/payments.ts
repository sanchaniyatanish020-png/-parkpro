import { Router } from 'express'
import type { Pass, WalkIn } from '../../src/types'
import { uid } from '../../src/lib/utils'
import { authenticate, requireOwner } from '../auth'
import { appendLog } from '../log'
import { parsePhone, parsePlate } from '../parsers'
import {
  deletePass,
  deleteWalkIn,
  findPaymentById,
  findReversalForPayment,
  getPass,
  getWalkIn,
  inTransaction,
  insertPayment,
  updateWalkIn,
  upsertPass,
} from '../repository'
import { asObject, fail, num, oneOf, optionalStr, str } from '../validate'

const router = Router()
router.use(authenticate)

router.delete('/:id', requireOwner, (req, res) => {
  const payment = findPaymentById(String(req.params.id))
  if (!payment) fail(404, 'Payment record not found')
  if (payment.entryType === 'reversal') {
    fail(400, 'Cannot delete a reversal entry')
  }

  const now = new Date().toISOString()

  const result = inTransaction(() => {
    const alreadyReversed = findReversalForPayment(payment.sourceType, payment.sourceId)
    if (alreadyReversed) {
      fail(409, 'This payment record has already been deleted')
    }

    const reversal = insertPayment({
      id: uid('rev_'),
      passId: payment.passId,
      sourceType: payment.sourceType,
      sourceId: payment.sourceId,
      entryType: 'reversal',
      amountMinor: -Math.abs(payment.amountMinor),
      paymentMode: payment.paymentMode,
      transactionId: payment.transactionId,
      collectedBy: payment.collectedBy,
      collectedByUsername: payment.collectedByUsername,
      collectedByUserId: payment.collectedByUserId,
      occurredAt: payment.occurredAt,
      capturedAt: now,
      receivedAt: now,
      origin: 'server',
      note: `Deleted wrong entry/payment by ${req.user!.name}`,
    })

    let deletedWalkInId: string | undefined
    let deletedPassId: string | undefined
    let updatedPass: Pass | undefined

    if (payment.sourceType === 'walkin') {
      if (deleteWalkIn(payment.sourceId)) {
        deletedWalkInId = payment.sourceId
      }
    } else if (payment.sourceType === 'pass' && payment.passId) {
      const pass = getPass(payment.passId)
      if (pass) {
        if (payment.sourceId === pass.id) {
          if (deletePass(pass.id)) {
            deletedPassId = pass.id
          }
        } else {
          const nextPaid = Math.max(0, Math.round(((pass.paidAmount ?? pass.amount) - payment.amount) * 100) / 100)
          const nextStatus: Pass['paymentStatus'] =
            nextPaid >= pass.amount ? 'paid' : nextPaid > 0 ? 'partial' : 'pending'
          updatedPass = {
            ...pass,
            paidAmount: nextPaid,
            paymentStatus: nextStatus,
            updatedAt: now,
          }
          upsertPass(updatedPass)
        }
      }
    } else if (payment.sourceType === 'renewal' && payment.passId) {
      const pass = getPass(payment.passId)
      if (pass) {
        const nextAmount = Math.max(0, Math.round((pass.amount - payment.amount) * 100) / 100)
        const nextPaid = Math.max(0, Math.round(((pass.paidAmount ?? pass.amount) - payment.amount) * 100) / 100)
        updatedPass = {
          ...pass,
          amount: nextAmount,
          paidAmount: nextPaid,
          paymentStatus: nextPaid >= nextAmount ? 'paid' : nextPaid > 0 ? 'partial' : 'pending',
          updatedAt: now,
        }
        upsertPass(updatedPass)
      }
    }

    appendLog(
      'system',
      `Deleted wrong ${payment.sourceType} payment · ₹${payment.amount} (${payment.paymentMode}) by ${req.user!.name}`,
      'warn',
      {
        paymentId: payment.id,
        sourceType: payment.sourceType,
        sourceId: payment.sourceId,
        amount: payment.amount,
        deletedBy: req.user!.username,
      },
    )

    return { ok: true as const, reversal, deletedWalkInId, deletedPassId, updatedPass }
  })

  res.json(result)
})

router.patch('/:id', requireOwner, (req, res) => {
  const payment = findPaymentById(String(req.params.id))
  if (!payment) fail(404, 'Payment record not found')
  if (payment.entryType === 'reversal') {
    fail(400, 'Cannot edit a reversal entry')
  }

  const body = asObject(req.body)
  const amount = num(body.amount, 'Amount', { min: 1, max: 10_000_000 })
  const paymentMode = oneOf(body.paymentMode ?? payment.paymentMode, 'Payment mode', ['cash', 'upi', 'card'] as const)
  const transactionId = optionalStr(body.transactionId, 'Transaction ID', 80)
  const nextName = body.name !== undefined ? str(body.name, 'Name', { max: 80 }) : undefined
  const nextPhone = body.phone !== undefined ? parsePhone(body.phone) : undefined
  const nextVehicle =
    body.vehicle !== undefined && String(body.vehicle).trim() !== '' ? parsePlate(body.vehicle) : undefined
  const now = new Date().toISOString()

  const result = inTransaction(() => {
    const alreadyReversed = findReversalForPayment(payment.sourceType, payment.sourceId)
    if (alreadyReversed) {
      fail(409, 'This payment record was already deleted or replaced')
    }

    const reversal = insertPayment({
      id: uid('rev_'),
      passId: payment.passId,
      sourceType: payment.sourceType,
      sourceId: payment.sourceId,
      entryType: 'reversal',
      amountMinor: -Math.abs(payment.amountMinor),
      paymentMode: payment.paymentMode,
      transactionId: payment.transactionId,
      collectedBy: payment.collectedBy,
      collectedByUsername: payment.collectedByUsername,
      collectedByUserId: payment.collectedByUserId,
      occurredAt: payment.occurredAt,
      capturedAt: now,
      receivedAt: now,
      origin: 'server',
      note: `Edited payment by ${req.user!.name}`,
    })

    const baseSourceId = payment.sourceId.split('#')[0]
    const nextSourceId = `${baseSourceId}#${uid('')}`
    const replacement = insertPayment({
      id: uid('pay_'),
      passId: payment.passId,
      sourceType: payment.sourceType,
      sourceId: nextSourceId,
      entryType: 'payment',
      amountMinor: Math.round(amount * 100),
      paymentMode,
      transactionId: paymentMode === 'upi' ? transactionId : undefined,
      collectedBy: payment.collectedBy,
      collectedByUsername: payment.collectedByUsername,
      collectedByUserId: payment.collectedByUserId,
      occurredAt: payment.occurredAt,
      capturedAt: now,
      receivedAt: now,
      origin: 'server',
      note: `Edited from ₹${payment.amount} (${payment.paymentMode}) by ${req.user!.name}`,
    })

    let updatedWalkIn: WalkIn | undefined
    let updatedPass: Pass | undefined

    if (payment.sourceType === 'walkin') {
      const existingWalkIn = getWalkIn(baseSourceId)
      if (existingWalkIn) {
        updatedWalkIn = {
          ...existingWalkIn,
          name: nextName ?? existingWalkIn.name,
          phone: nextPhone ?? existingWalkIn.phone,
          vehicle: nextVehicle ?? existingWalkIn.vehicle,
          amount,
          paymentMode,
          transactionId: paymentMode === 'upi' ? transactionId : undefined,
        }
        updateWalkIn(updatedWalkIn)
      }
    } else if (payment.passId) {
      const existingPass = getPass(payment.passId)
      if (existingPass) {
        const diff = amount - payment.amount
        const nextAmount =
          payment.sourceType === 'renewal' || payment.sourceId.split('#')[0] === existingPass.id
            ? Math.max(0, Math.round((existingPass.amount + diff) * 100) / 100)
            : existingPass.amount
        const nextPaid = Math.max(
          0,
          Math.round(((existingPass.paidAmount ?? existingPass.amount) + diff) * 100) / 100,
        )
        updatedPass = {
          ...existingPass,
          name: nextName ?? existingPass.name,
          phone: nextPhone ?? existingPass.phone,
          vehicle: nextVehicle ?? existingPass.vehicle,
          amount: nextAmount,
          paidAmount: nextPaid,
          paymentStatus: nextPaid >= nextAmount ? 'paid' : nextPaid > 0 ? 'partial' : 'pending',
          paymentMode,
          transactionId: paymentMode === 'upi' ? transactionId : existingPass.transactionId,
          updatedAt: now,
        }
        upsertPass(updatedPass)
      }
    }

    appendLog(
      'system',
      `Edited ${payment.sourceType} payment · ₹${payment.amount} -> ₹${amount} (${paymentMode}) by ${req.user!.name}`,
      'info',
      {
        oldPaymentId: payment.id,
        newPaymentId: replacement?.id,
        oldAmount: payment.amount,
        newAmount: amount,
        editedBy: req.user!.username,
      },
    )

    return { ok: true as const, reversal, payment: replacement, updatedWalkIn, updatedPass }
  })

  res.json(result)
})

export default router
