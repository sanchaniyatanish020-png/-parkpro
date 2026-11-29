import { Router } from 'express'
import { authenticate, requireRole } from '../auth'
import { listPasses } from '../repository'
import { resetDemoData } from '../seed'
import { appendLog } from '../log'
import { env } from '../env'
import { fail } from '../validate'

const router = Router()

router.use((_req, _res, next) => {
  if (env.isProd && !env.demoLogin) {
    fail(404, 'Not available')
  }
  next()
})

router.use(authenticate, requireRole('owner'))

router.post('/reset', (_req, res) => {
  resetDemoData()
  appendLog('system', 'Demo data restored by owner', 'warn')
  res.json({ ok: true, passes: listPasses().length })
})

export default router
