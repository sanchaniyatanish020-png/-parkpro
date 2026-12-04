import { Router } from 'express'
import { hasPermission } from '../../src/lib/permissions'
import { uid } from '../../src/lib/utils'
import { authenticate } from '../auth'
import { appendLog } from '../log'
import { parseScanBody, parseWalkInBody } from '../parsers'
import {
  findPaymentBySource,
  getWalkIn,
  inTransaction,
  insertPayment,
  reconcileScans,
  upsertWalkIn,
} from '../repository'
import { asObject, fail } from '../validate'

const router = Router()
router.use(authenticate)

const MAX_OFFLINE_AGE_MS = 30 * 86_400_000
const MAX_FUTURE_SKEW_MS = 5 * 60_000

function validateCaptureTime(at: string): void {
  const captured = Date.parse(at)
  const now = Date.now()
  if (captured > now + MAX_FUTURE_SKEW_MS || captured < now - MAX_OFFLINE_AGE_MS) {
    fail(400, 'Offline record timestamp is outside the accepted 30-day window')
  }
}

/** Uploads records captured while the gate device was offline. */
router.post('/', (req, res) => {
  const body = asObject(req.body)
  const scanRecords = Array.isArray(body.scans) ? body.scans : []
  const walkinRecords = Array.isArray(body.walkins) ? body.walkins : []
  if (scanRecords.length > 500 || walkinRecords.length > 500) {
    fail(400, 'Sync batches are limited to 500 scans and 500 walk-ins')
  }
  if (scanRecords.length === 0 && walkinRecords.length === 0) fail(400, 'No offline records supplied')

  const receivedAt = new Date().toISOString()
  const scans = scanRecords.map((value) => {
    const scan = parseScanBody(value, uid('s_'))
    validateCaptureTime(scan.at)
    scan.passId = undefined
    scan.direction = 'DENIED'
    scan.outcome = 'unknown'
    scan.receivedAt = receivedAt
    return scan
  })
  const walkins = walkinRecords.map((value) => {
    const entry = parseWalkInBody(value)
    validateCaptureTime(entry.at)
    entry.collectedBy = req.user!.name
    entry.collectedByUsername = req.user!.username
    entry.receivedAt = receivedAt
    entry.synced = true
    return entry
  })

  if (scans.length > 0 && !hasPermission(req.user!.role, req.user!.permissions, 'scan')) {
    fail(403, 'You do not have permission to upload scan events')
  }
  if (walkins.length > 0 && !hasPermission(req.user!.role, req.user!.permissions, 'walkin')) {
    fail(403, 'You do not have permission to upload walk-in entries')
  }

  const result = inTransaction(() => {
    const reconciledScans = reconcileScans(scans, false)
    const reconciledWalkins = walkins.map((entry) => {
      upsertWalkIn(entry)
      const saved = getWalkIn(entry.id)
      if (!saved) throw new Error('Synced walk-in could not be read back')
      if (saved.amount > 0 && !findPaymentBySource('walkin', saved.id)) {
        insertPayment({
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
          receivedAt,
          origin: 'offline_sync',
        })
      }
      return saved
    })
    appendLog(
      'sync',
      `${scans.length + walkins.length} offline records uploaded by ${req.user!.name}`,
      'success',
      { scans: scans.length, walkins: walkins.length, userId: req.user!.id },
    )
    return { reconciledScans, reconciledWalkins }
  })

  res.json({
    scans: scans.length,
    walkins: walkins.length,
    reconciledScans: result.reconciledScans.map(({ event }) => event),
    reconciledWalkins: result.reconciledWalkins,
    at: receivedAt,
  })
})

export default router
