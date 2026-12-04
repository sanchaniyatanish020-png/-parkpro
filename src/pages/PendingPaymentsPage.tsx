import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Banknote,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  IndianRupee,
  Phone,
  RotateCcw,
  Search,
  Smartphone,
  Ticket,
  Wallet,
} from 'lucide-react'
import { ExportModal, type ExportFormat } from '@/components/ExportModal'
import { PullToRefresh } from '@/components/PullToRefresh'
import { Sheet } from '@/components/Sheet'
import { Badge, Button, EmptyState, Segmented, TextInput } from '@/components/ui'
import { exportPendingPayments } from '@/lib/export'
import { formatDateShort, formatMoney, formatPlate, planLabel } from '@/lib/utils'
import { useAuth } from '@/state/AuthContext'
import { useData } from '@/state/DataContext'
import { useSettings } from '@/state/SettingsContext'
import { useToast } from '@/state/ToastContext'
import type { Pass, PayMode } from '@/types'

type DueFilter = 'all' | 'pending' | 'partial' | 'advance'

function getPaid(pass: Pass): number {
  return pass.paidAmount ?? pass.amount
}

function getDue(pass: Pass): number {
  return Math.max(0, Math.round((pass.amount - getPaid(pass)) * 100) / 100)
}

function getAdvance(pass: Pass): number {
  return Math.max(0, Math.round((getPaid(pass) - pass.amount) * 100) / 100)
}

export default function PendingPaymentsPage() {
  const { passes, collectPassPayment, refundPassAdvance, refresh } = useData()
  const { can } = useAuth()
  const { t, settings, lang } = useSettings()
  const { toast } = useToast()

  const canCollect = can('managePasses')

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<DueFilter>('all')
  const [exportOpen, setExportOpen] = useState(false)

  const [collectTarget, setCollectTarget] = useState<Pass | null>(null)
  const [payAmount, setPayAmount] = useState('')
  const [paymentMode, setPaymentMode] = useState<PayMode>('cash')
  const [transactionId, setTransactionId] = useState('')
  const [note, setNote] = useState('')
  const [payError, setPayError] = useState('')
  const [saving, setSaving] = useState(false)

  const [refundTarget, setRefundTarget] = useState<Pass | null>(null)
  const [refundAmount, setRefundAmount] = useState('')
  const [refundMode, setRefundMode] = useState<PayMode>('cash')
  const [refundNote, setRefundNote] = useState('')
  const [refundError, setRefundError] = useState('')
  const [refunding, setRefunding] = useState(false)

  const duePasses = useMemo(() => {
    return passes
      .filter((p) => getDue(p) > 0 || getAdvance(p) > 0)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  }, [passes])

  const counts = useMemo(() => {
    let pending = 0
    let partial = 0
    let advance = 0
    let totalDue = 0
    let totalAdvance = 0
    for (const p of duePasses) {
      const due = getDue(p)
      const adv = getAdvance(p)
      if (adv > 0) {
        advance += 1
        totalAdvance += adv
      } else {
        totalDue += due
        if (getPaid(p) > 0) partial += 1
        else pending += 1
      }
    }
    return { all: duePasses.length, pending, partial, advance, totalDue, totalAdvance }
  }, [duePasses])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return duePasses.filter((p) => {
      const adv = getAdvance(p)
      const isPartial = adv === 0 && getPaid(p) > 0
      const isPending = adv === 0 && getPaid(p) === 0
      if (filter === 'pending' && !isPending) return false
      if (filter === 'partial' && !isPartial) return false
      if (filter === 'advance' && adv === 0) return false
      if (!q) return true
      return (
        p.name.toLowerCase().includes(q) ||
        (p.companyName?.toLowerCase().includes(q) ?? false) ||
        p.phone.toLowerCase().includes(q) ||
        p.vehicle.toLowerCase().includes(q) ||
        p.token.toLowerCase().includes(q)
      )
    })
  }, [duePasses, filter, query])

  const openCollectSheet = (pass: Pass) => {
    const due = getDue(pass)
    setCollectTarget(pass)
    setPayAmount(String(due))
    setPaymentMode('cash')
    setTransactionId('')
    setNote('')
    setPayError('')
  }

  const closeCollectSheet = () => {
    if (saving) return
    setCollectTarget(null)
    setPayError('')
  }

  const handleCollectSubmit = async () => {
    if (!collectTarget) return
    const due = getDue(collectTarget)
    const amount = Number(payAmount)
    if (!Number.isFinite(amount) || amount <= 0) {
      setPayError('Enter a valid amount greater than 0')
      return
    }
    if (amount > due) {
      setPayError(`Amount cannot exceed remaining due (${formatMoney(due, lang)})`)
      return
    }
    setPayError('')
    setSaving(true)
    try {
      const updated = await collectPassPayment(collectTarget.id, {
        amount,
        paymentMode,
        transactionId: paymentMode === 'upi' ? transactionId.trim() || undefined : undefined,
        note: note.trim() || undefined,
      })
      const remaining = getDue(updated)
      toast({
        message:
          remaining <= 0
            ? `Full payment collected for ${updated.name}`
            : `Collected ${formatMoney(amount, lang)} · Remaining due ${formatMoney(remaining, lang)}`,
        tone: 'success',
      })
      setCollectTarget(null)
    } catch (error) {
      const msg = error instanceof Error ? error.message : t('toast.error')
      setPayError(msg)
      toast({ message: msg, tone: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const openRefundSheet = (pass: Pass) => {
    const adv = getAdvance(pass)
    setRefundTarget(pass)
    setRefundAmount(String(adv))
    setRefundMode('cash')
    setRefundNote('')
    setRefundError('')
  }

  const closeRefundSheet = () => {
    if (refunding) return
    setRefundTarget(null)
    setRefundError('')
  }

  const handleRefundSubmit = async () => {
    if (!refundTarget) return
    const adv = getAdvance(refundTarget)
    const amount = Number(refundAmount)
    if (!Number.isFinite(amount) || amount <= 0) {
      setRefundError('Enter a valid refund amount greater than 0')
      return
    }
    if (amount > adv) {
      setRefundError(`Refund cannot exceed available Jama (${formatMoney(adv, lang)})`)
      return
    }
    setRefundError('')
    setRefunding(true)
    try {
      const updated = await refundPassAdvance(refundTarget.id, {
        amount,
        paymentMode: refundMode,
        note: refundNote.trim() || undefined,
      })
      const remaining = getAdvance(updated)
      toast({
        message:
          remaining <= 0
            ? `Refunded full Jama (${formatMoney(amount, lang)}) to ${updated.name}`
            : `Refunded ${formatMoney(amount, lang)} · Remaining Jama ${formatMoney(remaining, lang)}`,
        tone: 'success',
      })
      setRefundTarget(null)
    } catch (error) {
      const msg = error instanceof Error ? error.message : t('toast.error')
      setRefundError(msg)
      toast({ message: msg, tone: 'error' })
    } finally {
      setRefunding(false)
    }
  }

  const handleExport = async (format: ExportFormat) => {
    try {
      await exportPendingPayments(filtered, settings.siteName, format)
      const label = format === 'excel' ? 'Excel (.xlsx)' : format === 'pdf' ? 'PDF (.pdf)' : 'CSV (.csv)'
      toast({ message: `Pending dues report downloaded as ${label}`, tone: 'success' })
    } catch {
      toast({ message: t('toast.error'), tone: 'error' })
    }
  }

  return (
    <PullToRefresh onRefresh={async () => { await refresh() }}>
      <div className="mx-auto max-w-6xl space-y-5 px-4 pb-24 pt-4 sm:px-6 lg:pb-10">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-navy-900 dark:text-white">
              Pending Dues
            </h1>
            <p className="mt-0.5 text-sm text-navy-500 dark:text-navy-300">
              Track unpaid or partially paid passes, collect payments, and export pending reports
            </p>
          </div>
          <Button
            variant="ghost"
            icon={Download}
            onClick={() => setExportOpen(true)}
            disabled={filtered.length === 0}
            className="min-h-[44px] px-4 text-sm"
          >
            Export Report
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="surface p-4">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold uppercase tracking-wider text-navy-400 dark:text-navy-300">
                Total Pending Due
              </p>
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
                <IndianRupee className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            <p className="mt-2 font-mono text-2xl font-extrabold text-amber-600 dark:text-amber-300">
              {formatMoney(counts.totalDue, lang)}
            </p>
            <p className="mt-0.5 text-xs text-navy-400 dark:text-navy-300">
              Across {counts.all} {counts.all === 1 ? 'pass' : 'passes'}
            </p>
          </div>

          <div className="surface p-4">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold uppercase tracking-wider text-navy-400 dark:text-navy-300">
                Unpaid (Pending)
              </p>
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-red-500/15 text-red-600 dark:text-red-300">
                <Clock className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            <p className="mt-2 font-mono text-2xl font-extrabold text-navy-900 dark:text-white">
              {counts.pending}
            </p>
            <p className="mt-0.5 text-xs text-navy-400 dark:text-navy-300">No payment received yet</p>
          </div>

          <div className="surface p-4">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold uppercase tracking-wider text-navy-400 dark:text-navy-300">
                Advance / Jama
              </p>
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                <Wallet className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            <p className="mt-2 font-mono text-2xl font-extrabold text-emerald-600 dark:text-emerald-300">
              {formatMoney(counts.totalAdvance, lang)}
            </p>
            <p className="mt-0.5 text-xs text-navy-400 dark:text-navy-300">
              {counts.advance} {counts.advance === 1 ? 'pass' : 'passes'} with advance credit
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="w-full sm:max-w-xs">
            <TextInput
              label=""
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, phone, plate, pass..."
              icon={Search}
            />
          </div>
          <Segmented<DueFilter>
            ariaLabel="Filter pending dues"
            value={filter}
            onChange={setFilter}
            options={[
              { id: 'all', label: `All (${counts.all})` },
              { id: 'pending', label: `Pending (${counts.pending})` },
              { id: 'partial', label: `Partial (${counts.partial})` },
              { id: 'advance', label: `Jama (${counts.advance})` },
            ]}
          />
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title={counts.all === 0 ? 'No pending dues' : 'No matching pending dues'}
            body={
              counts.all === 0
                ? 'All pass payments have been received.'
                : 'Try clearing your search or changing the filter.'
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {filtered.map((pass) => {
              const paid = getPaid(pass)
              const due = getDue(pass)
              const adv = getAdvance(pass)
              const isAdvance = adv > 0
              const isPartial = !isAdvance && paid > 0
              return (
                <div
                  key={pass.id}
                  className="surface flex flex-col justify-between gap-4 p-4 transition hover:border-navy-200 dark:hover:border-white/20"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/admin/passes/${pass.id}`}
                          className="truncate text-base font-bold text-navy-900 hover:text-[#1868FE] dark:text-white dark:hover:text-sky-400"
                        >
                          {pass.name}
                        </Link>
                        <Badge tone={isAdvance ? 'success' : isPartial ? 'amber' : 'danger'}>
                          {isAdvance ? 'Advance (Jama)' : isPartial ? 'Partial' : 'Pending'}
                        </Badge>
                        <Badge tone="neutral">Company: {pass.companyName || '-'}</Badge>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-navy-500 dark:text-navy-300">
                        <span className="font-mono font-bold text-[#1868FE] dark:text-sky-400">
                          {formatPlate(pass.vehicle)}
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Phone className="h-3 w-3" aria-hidden="true" />
                          {pass.phone}
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Ticket className="h-3 w-3" aria-hidden="true" />
                          {pass.token}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-navy-400 dark:text-navy-300">
                        {planLabel(pass.plan, t)} · {formatDateShort(pass.startDate, lang)} –{' '}
                        {formatDateShort(pass.endDate, lang)}
                      </p>
                    </div>

                    <div className="shrink-0 text-right">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-navy-400 dark:text-navy-300">
                        {isAdvance ? 'Jama' : 'Due'}
                      </p>
                      <p
                        className={`font-mono text-lg font-extrabold ${
                          isAdvance
                            ? 'text-emerald-600 dark:text-emerald-300'
                            : 'text-amber-600 dark:text-amber-300'
                        }`}
                      >
                        {isAdvance ? `+${formatMoney(adv, lang)}` : formatMoney(due, lang)}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-navy-100 pt-3 dark:border-white/10">
                    <div className="flex items-center gap-4 text-xs text-navy-500 dark:text-navy-300">
                      <span>
                        Total:{' '}
                        <strong className="font-mono text-navy-800 dark:text-white">
                          {formatMoney(pass.amount, lang)}
                        </strong>
                      </span>
                      <span>
                        Paid:{' '}
                        <strong className="font-mono text-emerald-600 dark:text-emerald-400">
                          {formatMoney(paid, lang)}
                        </strong>
                      </span>
                    </div>

                    {isAdvance ? (
                      canCollect ? (
                        <Button
                          variant="ghost"
                          icon={RotateCcw}
                          onClick={() => openRefundSheet(pass)}
                          className="min-h-[40px] px-3.5 text-xs text-emerald-700 dark:text-emerald-300"
                        >
                          Refund Jama
                        </Button>
                      ) : (
                        <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-300">
                          Auto-deducts on next renewal
                        </span>
                      )
                    ) : (
                      canCollect && (
                        <Button
                          variant="primary"
                          icon={IndianRupee}
                          onClick={() => openCollectSheet(pass)}
                          className="min-h-[40px] px-3.5 text-xs"
                        >
                          Collect Payment
                        </Button>
                      )
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}

        <Sheet
          open={Boolean(collectTarget)}
          onClose={closeCollectSheet}
          title="Collect Due Payment"
          subtitle={
            collectTarget
              ? `${collectTarget.name} · ${formatPlate(collectTarget.vehicle)} (${collectTarget.token})`
              : undefined
          }
          footer={
            <div className="flex gap-2">
              <Button variant="ghost" full onClick={closeCollectSheet} disabled={saving} className="min-h-[48px]">
                {t('action.cancel')}
              </Button>
              <Button
                variant="primary"
                full
                loading={saving}
                onClick={() => void handleCollectSubmit()}
                icon={CheckCircle2}
                className="min-h-[48px]"
              >
                Confirm Payment
              </Button>
            </div>
          }
        >
          {collectTarget && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-2 rounded-2xl border border-navy-100 bg-navy-50/70 p-3 text-center dark:border-white/10 dark:bg-white/[0.03]">
                <div>
                  <p className="text-[11px] font-semibold uppercase text-navy-400">Total</p>
                  <p className="font-mono text-sm font-bold text-navy-900 dark:text-white">
                    {formatMoney(collectTarget.amount, lang)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase text-navy-400">Paid</p>
                  <p className="font-mono text-sm font-bold text-emerald-600 dark:text-emerald-400">
                    {formatMoney(getPaid(collectTarget), lang)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase text-navy-400">Remaining</p>
                  <p className="font-mono text-sm font-bold text-amber-600 dark:text-amber-300">
                    {formatMoney(getDue(collectTarget), lang)}
                  </p>
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setPayAmount(String(getDue(collectTarget)))
                      setPayError('')
                    }}
                    className="text-xs font-semibold text-[#1868FE] hover:underline dark:text-sky-400"
                  >
                    Fill Full Due ({formatMoney(getDue(collectTarget), lang)})
                  </button>
                </div>
                <TextInput
                  id="collect-amount"
                  label="Amount Receiving"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={getDue(collectTarget)}
                  step={1}
                  value={payAmount}
                  onChange={(e) => {
                    setPayAmount(e.target.value)
                    if (payError) setPayError('')
                  }}
                  icon={IndianRupee}
                />
              </div>

              <div>
                <p className="label">{t('admin.paymentMode')}</p>
                <Segmented<PayMode>
                  ariaLabel={t('admin.paymentMode')}
                  value={paymentMode}
                  onChange={setPaymentMode}
                  options={[
                    { id: 'cash', label: t('pay.cash'), icon: Banknote },
                    { id: 'upi', label: t('pay.upi'), icon: Smartphone },
                    { id: 'card', label: t('pay.card'), icon: CreditCard },
                  ]}
                />
              </div>

              {paymentMode === 'upi' && (
                <TextInput
                  label="UPI Transaction / Reference ID"
                  value={transactionId}
                  onChange={(e) => setTransactionId(e.target.value)}
                  placeholder="Optional UPI ref"
                  optionalLabel={t('common.optional')}
                />
              )}

              <TextInput
                label={t('common.notes')}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. Paid at gate"
                optionalLabel={t('common.optional')}
              />

              {payError && (
                <p role="alert" className="text-xs font-semibold text-red-600 dark:text-red-400">
                  {payError}
                </p>
              )}
            </div>
          )}
        </Sheet>

        <ExportModal
          open={exportOpen}
          onClose={() => setExportOpen(false)}
          onExport={handleExport}
          title="Export Pending Dues Report"
          subtitle={`${settings.siteName} · ${filtered.length} pending passes · Total Due ${formatMoney(
            filtered.reduce((s, p) => s + getDue(p), 0),
            lang,
          )}`}
        />

        <Sheet
          open={Boolean(refundTarget)}
          onClose={closeRefundSheet}
          title="Refund Advance / Jama"
          subtitle={
            refundTarget
              ? `${refundTarget.name} · ${formatPlate(refundTarget.vehicle)} (${refundTarget.token})`
              : undefined
          }
          footer={
            <div className="flex gap-2">
              <Button variant="ghost" full onClick={closeRefundSheet} disabled={refunding} className="min-h-[48px]">
                {t('action.cancel')}
              </Button>
              <Button
                variant="primary"
                full
                loading={refunding}
                onClick={() => void handleRefundSubmit()}
                icon={RotateCcw}
                className="min-h-[48px]"
              >
                Confirm Refund
              </Button>
            </div>
          }
        >
          {refundTarget && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-2 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3 text-center dark:border-emerald-500/20 dark:bg-emerald-500/10">
                <div>
                  <p className="text-[11px] font-semibold uppercase text-navy-400">Pass Total</p>
                  <p className="font-mono text-sm font-bold text-navy-900 dark:text-white">
                    {formatMoney(refundTarget.amount, lang)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase text-navy-400">Total Paid</p>
                  <p className="font-mono text-sm font-bold text-navy-900 dark:text-white">
                    {formatMoney(getPaid(refundTarget), lang)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase text-emerald-700 dark:text-emerald-300">
                    Jama Available
                  </p>
                  <p className="font-mono text-sm font-bold text-emerald-700 dark:text-emerald-300">
                    {formatMoney(getAdvance(refundTarget), lang)}
                  </p>
                </div>
              </div>

              <TextInput
                label="Refund Amount"
                type="number"
                inputMode="numeric"
                min={1}
                max={getAdvance(refundTarget)}
                step={1}
                value={refundAmount}
                onChange={(e) => {
                  setRefundAmount(e.target.value)
                  if (refundError) setRefundError('')
                }}
                icon={IndianRupee}
              />

              <div>
                <p className="label">{t('admin.paymentMode')}</p>
                <Segmented<PayMode>
                  ariaLabel={t('admin.paymentMode')}
                  value={refundMode}
                  onChange={setRefundMode}
                  options={[
                    { id: 'cash', label: t('pay.cash'), icon: Banknote },
                    { id: 'upi', label: t('pay.upi'), icon: Smartphone },
                    { id: 'card', label: t('pay.card'), icon: CreditCard },
                  ]}
                />
              </div>

              <TextInput
                label={t('common.notes')}
                value={refundNote}
                onChange={(e) => setRefundNote(e.target.value)}
                placeholder="e.g. Returned Jama cash to member"
                optionalLabel={t('common.optional')}
              />

              {refundError && (
                <p role="alert" className="text-xs font-semibold text-red-600 dark:text-red-400">
                  {refundError}
                </p>
              )}
            </div>
          )}
        </Sheet>
      </div>
    </PullToRefresh>
  )
}
