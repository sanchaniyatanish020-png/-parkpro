import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, CheckCircle2, MessageCircle, SkipForward } from 'lucide-react'
import { Sheet } from '@/components/Sheet'
import { Badge, Button } from '@/components/ui'
import { useSettings } from '@/state/SettingsContext'
import { useData } from '@/state/DataContext'
import { formatPlate, formatDate, planLabel } from '@/lib/utils'
import type { WhatsappCustomerItem } from '@/lib/whatsappReminders'

interface BulkWhatsappSenderModalProps {
  open: boolean
  onClose: () => void
  items: WhatsappCustomerItem[]
  onComplete: () => void
}

export function BulkWhatsappSenderModal({ open, onClose, items, onComplete }: BulkWhatsappSenderModalProps) {
  const { t, lang } = useSettings()
  const { markReminder } = useData()

  const [batchItems, setBatchItems] = useState<WhatsappCustomerItem[]>(items)
  const [currentIndex, setCurrentIndex] = useState(0)
  const [openedIndexSet, setOpenedIndexSet] = useState<Set<number>>(new Set())
  const [confirmedIndexSet, setConfirmedIndexSet] = useState<Set<number>>(new Set())
  const [skippedIndexSet, setSkippedIndexSet] = useState<Set<number>>(new Set())
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const wasOpen = useRef(false)

  useEffect(() => {
    if (open && !wasOpen.current) {
      setBatchItems(items)
      setCurrentIndex(0)
      setOpenedIndexSet(new Set())
      setConfirmedIndexSet(new Set())
      setSkippedIndexSet(new Set())
      setSubmitting(false)
      setError('')
    }
    wasOpen.current = open
  }, [open, items])

  if (!open) return null

  const currentItem = batchItems[currentIndex]
  const isFinished = currentIndex >= batchItems.length

  const handleOpenWhatsApp = () => {
    if (!currentItem || !currentItem.waUrl) return
    window.open(currentItem.waUrl, '_blank', 'noopener,noreferrer')
    setOpenedIndexSet((prev) => new Set(prev).add(currentIndex))
    void markReminder(currentItem.pass.id, currentItem.message, {
      channel: 'click_to_chat',
      status: 'opened',
      reminderType: currentItem.windowType,
    }).catch(() => undefined)
  }

  const handleConfirmSent = async () => {
    if (!currentItem) return
    setSubmitting(true)
    try {
      await markReminder(currentItem.pass.id, currentItem.message, {
        channel: 'click_to_chat',
        status: 'sent',
        reminderType: currentItem.windowType,
      })
      setConfirmedIndexSet((prev) => new Set(prev).add(currentIndex))
      setError('')
      moveToNext()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('whatsapp.saveError'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleSkip = async () => {
    if (!currentItem) return
    setSubmitting(true)
    try {
      await markReminder(currentItem.pass.id, currentItem.message, {
        channel: 'click_to_chat',
        status: 'skipped',
        reminderType: currentItem.windowType,
      })
      setSkippedIndexSet((prev) => new Set(prev).add(currentIndex))
      setError('')
      moveToNext()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('whatsapp.saveError'))
    } finally {
      setSubmitting(false)
    }
  }

  const moveToNext = () => {
    if (currentIndex + 1 < batchItems.length) {
      setCurrentIndex((prev) => prev + 1)
    } else {
      setCurrentIndex(batchItems.length)
      onComplete()
    }
  }

  const progressPercentage = batchItems.length ? Math.round((currentIndex / batchItems.length) * 100) : 0

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('whatsapp.sendTitle')}
      subtitle={t('whatsapp.customersSelected', { n: batchItems.length })}
      desktopFullscreen
    >
      <div className="space-y-4">
        {/* Progress Bar */}
        <div className="rounded-2xl border border-navy-100 bg-navy-50/50 p-4 dark:border-white/10 dark:bg-white/5">
          <div className="flex items-center justify-between text-xs font-semibold text-navy-700 dark:text-navy-200">
            <span>
              {t('whatsapp.customerProgress', { current: Math.min(currentIndex + 1, batchItems.length), total: batchItems.length })}
            </span>
            <span>{t('whatsapp.processed', { n: progressPercentage })}</span>
          </div>
          <div
            role="progressbar"
            aria-label={t('whatsapp.batchProgress')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercentage}
            className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-navy-200/50 dark:bg-white/10"
          >
            <div
              className="h-full bg-[#16A34A] transition-all duration-300"
              style={{ width: `${progressPercentage}%` }}
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-4 text-xs font-medium text-navy-600 dark:text-navy-300">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full bg-[#16A34A]" />
              {t('whatsapp.sentConfirmed')}: <b className="text-navy-900 dark:text-white">{confirmedIndexSet.size}</b>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full bg-amber-500" />
              {t('whatsapp.opened')}: <b className="text-navy-900 dark:text-white">{openedIndexSet.size}</b>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full bg-navy-400" />
              {t('whatsapp.skipped')}: <b className="text-navy-900 dark:text-white">{skippedIndexSet.size}</b>
            </span>
          </div>
        </div>

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {isFinished ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-emerald-200 bg-emerald-50/60 p-8 text-center dark:border-emerald-500/20 dark:bg-emerald-500/10">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
              <CheckCircle2 className="h-8 w-8" />
            </div>
            <h3 className="mt-4 text-lg font-bold text-navy-900 dark:text-white">{t('whatsapp.batchCompleted')}</h3>
            <p className="mt-1 text-sm text-navy-600 dark:text-navy-300">
              {t('whatsapp.batchCompletedBody', { n: batchItems.length })}
            </p>
            <div className="mt-6 flex gap-3">
              <Button variant="primary" onClick={onClose} className="px-6">
                {t('action.done')}
              </Button>
            </div>
          </div>
        ) : (
          currentItem && (
            <div className="rounded-2xl border border-navy-100 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-navy-900">
              {/* Customer Header */}
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-navy-100 pb-4 dark:border-white/10">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-bold text-navy-900 dark:text-white">{currentItem.pass.name}</h3>
                    {currentItem.windowType === 'expired' ? (
                      <Badge tone="danger">{t('status.expired')}</Badge>
                    ) : currentItem.windowType === 'today' ? (
                      <Badge tone="amber">{t('whatsapp.expiringToday')}</Badge>
                    ) : currentItem.windowType === '1_day' ? (
                      <Badge tone="warning">{t('whatsapp.tomorrow')}</Badge>
                    ) : (
                      <Badge tone="neutral">{t('whatsapp.filter3Days')}</Badge>
                    )}
                  </div>
                  <p className="mt-1 font-mono text-xs text-navy-500 dark:text-navy-300">
                    {formatPlate(currentItem.pass.vehicle)} · {planLabel(currentItem.pass.plan, t)} · {t('whatsapp.expiry')}:{' '}
                    {formatDate(currentItem.pass.endDate, lang)}
                  </p>
                </div>
                <div className="text-right">
                  <span className="font-mono text-xs font-semibold text-navy-700 dark:text-navy-200">
                    +{currentItem.formattedPhone}
                  </span>
                </div>
              </div>

              {/* Message Preview Box */}
              <div className="mt-4">
                <label className="text-xs font-bold uppercase tracking-wider text-navy-500 dark:text-navy-400">
                  {t('whatsapp.messagePreview')}
                </label>
                <div className="mt-1.5 whitespace-pre-wrap rounded-xl border border-emerald-200/80 bg-[#E7F8ED]/60 p-4 font-sans text-xs leading-relaxed text-navy-900 dark:border-emerald-500/20 dark:bg-emerald-950/20 dark:text-emerald-100">
                  {currentItem.message}
                </div>
              </div>

              {/* Action Flow */}
              <div className="mt-5 space-y-3">
                <div className="flex flex-col gap-2.5 sm:flex-row">
                  {/* Step 1: Open WhatsApp */}
                  <Button
                    variant="primary"
                    onClick={handleOpenWhatsApp}
                    icon={MessageCircle}
                    className="flex-1 bg-[#25D366] text-white hover:bg-[#20ba59] active:bg-[#1da850]"
                  >
                    {t('whatsapp.openChat')}
                  </Button>

                  {/* Step 2: Confirm Sent */}
                  <Button
                    variant="navy"
                    onClick={handleConfirmSent}
                    disabled={submitting || !openedIndexSet.has(currentIndex)}
                    icon={Check}
                    className="flex-1 bg-[#1A4C8B] hover:bg-[#163f73]"
                  >
                    {t('whatsapp.markSentNext')}
                  </Button>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <Button
                    variant="ghost"
                    onClick={handleSkip}
                    disabled={submitting}
                    icon={SkipForward}
                    className="text-xs text-navy-500"
                  >
                    {t('whatsapp.skipCustomer')}
                  </Button>

                  <span className="text-[11px] text-navy-400">
                    {t('whatsapp.instructions')}
                  </span>
                </div>
              </div>
            </div>
          )
        )}
      </div>
    </Sheet>
  )
}
