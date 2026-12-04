import { Router } from 'express'
import type { ScanEvent } from '../../src/types'
import { daysLeft, uid } from '../../src/lib/utils'
import { authenticate, requirePermission } from '../auth'
import { appendLog } from '../log'
import { parseScanBody } from '../parsers'
import { listScans, reconcileScans } from '../repository'
import { asObject, fail, oneOf, optionalStr, str } from '../validate'

const router = Router()
router.use(authenticate)

router.get('/', requirePermission('history', 'parked', 'scan', 'dashboard', 'revenue', 'reports'), (_req, res) => {
  res.json({ scans: listScans() })
})

/** Gate decision: looks up the pass, alternates IN/OUT and records the event. */
router.post('/scan', requirePermission('scan'), (req, res) => {
  const body = asObject(req.body)
  const text = str(body.text, 'Pass code', { max: 512 })
  const source = oneOf(body.source, 'Source', ['camera', 'manual'] as const)
  const eventId = optionalStr(body.eventId, 'Event id', 64)
  if (eventId && !/^s_[a-z0-9_-]+$/i.test(eventId)) fail(400, 'eventId must be a client-generated scan event id')
  const event: ScanEvent = {
    id: eventId ?? uid('s_'),
    token: text.slice(0, 48),
    direction: 'DENIED',
    outcome: 'unknown',
    at: new Date().toISOString(),
    source,
    synced: true,
  }
  const { event: saved, pass } = reconcileScans([event])[0]
  const label = saved.direction === 'IN' ? 'Entry' : saved.direction === 'OUT' ? 'Exit' : 'Denied'
  appendLog(
    'scan',
    pass
      ? `${label} · ${pass.name} · ${pass.vehicle}${saved.outcome === 'expiring' ? ' · expiring' : ''}${saved.outcome === 'expired' ? ' · pass expired' : ''}`
      : 'Unknown pass scanned',
    saved.direction === 'DENIED' ? 'error' : saved.outcome === 'expiring' ? 'warn' : 'success',
    { passId: pass?.id, direction: saved.direction, eventId: saved.id },
  )

  res.json({
    outcome: saved.outcome,
    direction: saved.direction,
    pass,
    daysLeft: pass ? daysLeft(pass.endDate) : undefined,
    at: saved.at,
    message: saved.token,
    event: saved,
    notFound: saved.outcome === 'unknown',
  })
})

/** Records an event produced while the device was offline. */
router.post('/', requirePermission('scan'), (req, res) => {
  const event = parseScanBody(req.body)
  const saved = reconcileScans([event])[0].event
  appendLog('scan', `Offline scan uploaded · ${saved.direction}`, saved.direction === 'DENIED' ? 'warn' : 'info', {
    eventId: saved.id,
    direction: saved.direction,
  })
  res.status(201).json({ scan: saved })
})

export default router
