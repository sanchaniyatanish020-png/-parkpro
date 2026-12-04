import { Router } from 'express'
import { uid } from '../../src/lib/utils'
import { authenticate, requirePermission } from '../auth'
import { appendLog } from '../log'
import { parseWalkInBody } from '../parsers'
import { getWalkIn, inTransaction, insertPayment, listWalkIns, upsertWalkIn } from '../repository'

const router = Router()
router.use(authenticate)

router.get('/', requirePermission('history', 'walkin', 'parked', 'dashboard', 'revenue', 'reports'), (_req, res) => {
  res.json({ walkins: listWalkIns() })
})

router.post('/', requirePermission('walkin'), (req, res) => {
  const entry = parseWalkInBody(req.body)
  const now = new Date().toISOString()
  entry.at = now
  entry.receivedAt = now
  entry.collectedBy = req.user!.name
  entry.collectedByUsername = req.user!.username

  const result = inTransaction(() => {
    const prior = getWalkIn(entry.id)
    upsertWalkIn(entry)
    const saved = getWalkIn(entry.id)
    if (!saved) throw new Error('Walk-in could not be read back')
    const payment =
      saved.amount > 0
        ? insertPayment({
            id: uid('pay_'),
            sourceType: 'walkin',
            sourceId: saved.id,
            entryType: 'payment',
            amountMinor: Math.round(saved.amount * 100),
            paymentMode: saved.paymentMode ?? 'cash',
            transactionId: saved.transactionId,
            collectedBy: saved.collectedBy,
            collectedByUsername: saved.collectedByUsername,
            collectedByUserId: req.user!.id,
            occurredAt: saved.at,
            capturedAt: saved.at,
            receivedAt: saved.receivedAt ?? now,
            origin: prior ? 'offline_sync' : 'server',
          })
        : null
    appendLog(
      'walkin',
      `Walk-in · ${saved.name} · ${saved.vehicle ?? 'no vehicle'} · ₹${saved.amount} (${saved.paymentMode})`,
      'success',
      { walkinId: saved.id, amount: saved.amount, payment: saved.paymentMode },
    )
    return { walkin: saved, payment }
  })

  res.status(201).json(result)
})

export default router
