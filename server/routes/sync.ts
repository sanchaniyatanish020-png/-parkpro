import { Router } from 'express'
import { hasPermission } from '../../src/lib/permissions'
import { uid } from '../../src/lib/utils'
import { authenticate } from '../auth'
import { parseScanBody, parseWalkInBody } from '../parsers'
import { reconcileScans, upsertWalkIn } from '../repository'
import { asObject, fail } from '../validate'

const router = Router()
router.use(authenticate)

/** Uploads records captured while the gate device was offline. */
router.post('/', (req, res) => {
  const body = asObject(req.body)
  const scanRecords = Array.isArray(body.scans) ? body.scans : []
  const walkinRecords = Array.isArray(body.walkins) ? body.walkins : []
  if (scanRecords.length > 500 || walkinRecords.length > 500) {
    fail(400, 'Sync batches are limited to 500 scans and 500 walk-ins')
  }
  const scans = scanRecords.map((value) => parseScanBody(value, uid('s_')))
  const walkins = walkinRecords.map(parseWalkInBody)

  if (scans.length > 0 && !hasPermission(req.user!.role, req.user!.permissions, 'scan')) {
    fail(403, 'You do not have permission to upload scan events')
  }
  if (walkins.length > 0 && !hasPermission(req.user!.role, req.user!.permissions, 'walkin')) {
    fail(403, 'You do not have permission to upload walk-in entries')
  }

  const reconciledScans = reconcileScans(scans)
  walkins.forEach((entry) => {
    entry.collectedBy = entry.collectedBy ?? req.user!.name
    entry.collectedByUsername = entry.collectedByUsername ?? req.user!.username
    upsertWalkIn(entry)
  })

  res.json({
    scans: scans.length,
    walkins: walkins.length,
    reconciledScans: reconciledScans.map(({ event }) => event),
    at: new Date().toISOString(),
  })
})

export default router
