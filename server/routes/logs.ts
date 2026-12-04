import { Router } from 'express'
import { authenticate, requirePermission, requireRole } from '../auth'
import { clearLogs, listLogs } from '../repository'

const router = Router()
router.use(authenticate)

router.get('/', requirePermission('employees', 'dashboard', 'revenue', 'reports'), (_req, res) => {
  res.json({ logs: listLogs() })
})

router.delete('/', requireRole('owner'), (_req, res) => {
  clearLogs()
  res.json({ ok: true })
})

export default router
