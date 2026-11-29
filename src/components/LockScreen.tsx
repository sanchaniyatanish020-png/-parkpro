import { useEffect, useRef, useState } from 'react'
import { Eye, EyeOff, Loader2, LockKeyhole, LogOut, ShieldAlert } from 'lucide-react'
import { Logo } from '@/components/Logo'
import { Button } from '@/components/ui'
import { useAuth } from '@/state/AuthContext'
import { useSettings } from '@/state/SettingsContext'
import { ApiError } from '@/lib/api'
import { vibrate, HAPTIC } from '@/lib/haptics'
import { playSound } from '@/lib/sound'

export function LockScreen() {
  const { locked, unlock, signOut, username, role } = useAuth()
  const { t, settings } = useSettings()
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!locked) {
      setPassword('')
      setShowPassword(false)
      setError('')
      setBusy(false)
    }
  }, [locked])

  useEffect(() => {
    if (!locked) return
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const blocked = Array.from(document.body.children)
      .filter((node): node is HTMLElement => node instanceof HTMLElement && !node.contains(panelRef.current))
      .map((node) => ({ node, inert: node.hasAttribute('inert'), ariaHidden: node.getAttribute('aria-hidden') }))
    blocked.forEach(({ node }) => {
      node.setAttribute('inert', '')
      node.setAttribute('aria-hidden', 'true')
    })
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      const controls = panelRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      )
      if (!controls?.length) return
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (!panelRef.current?.contains(document.activeElement)) {
        event.preventDefault()
        const target = event.shiftKey ? last : first
        target.focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      blocked.forEach(({ node, inert, ariaHidden }) => {
        node.toggleAttribute('inert', inert)
        if (ariaHidden === null) node.removeAttribute('aria-hidden')
        else node.setAttribute('aria-hidden', ariaHidden)
      })
      previousFocus?.focus()
    }
  }, [locked])

  if (!locked) return null

  const handleUnlock = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!password || busy) return

    setBusy(true)
    setError('')
    try {
      await unlock(password)
      setPassword('')
      playSound('success', settings.sound)
      vibrate(HAPTIC.success, settings.haptics)
    } catch (err) {
      setError(err instanceof ApiError && err.status !== 0 ? err.message : t('auth.wrongPin'))
      setPassword('')
      playSound('error', settings.sound)
      vibrate(HAPTIC.error, settings.haptics)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="lock-screen-title"
      className="fixed inset-0 z-[100] flex flex-col overflow-y-auto mesh-navy px-5 pb-[max(env(safe-area-inset-bottom),20px)] pt-[max(env(safe-area-inset-top),24px)] text-white"
    >
      <div className="flex items-center justify-between">
        <Logo size={32} invert wordmarkClass="text-white text-lg" />
        <button
          type="button"
          onClick={signOut}
          className="flex min-h-[48px] items-center gap-1.5 rounded-xl px-2 text-sm font-semibold text-navy-200 hover:text-white"
        >
          <LogOut className="h-4 w-4" aria-hidden="true" />
          {t('action.signOut')}
        </button>
      </div>

      <div className="mx-auto flex w-full max-w-[360px] flex-1 flex-col justify-center py-6">
        <div className="mb-4 flex justify-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-3xl border border-white/15 bg-white/[0.07] text-[#38BDF8]">
            <LockKeyhole className="h-8 w-8" aria-hidden="true" />
          </span>
        </div>

        <h1 id="lock-screen-title" className="text-center font-display text-2xl font-semibold">{t('auth.lockedTitle')}</h1>
        <p className="mt-1 text-center text-sm text-navy-200">{t('auth.lockedSubtitle')}</p>

        <div className="mt-3 flex justify-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-3 py-1 text-xs font-semibold text-blue-300">
            {role === 'owner' ? t('auth.owner') : t('auth.gateStaff')}: {username}
          </span>
        </div>

        <form onSubmit={handleUnlock} className="mt-6 space-y-4">
          {error && (
            <div id="lock-password-error" role="alert" className="flex items-center gap-2 rounded-xl bg-danger/15 border border-danger/30 px-3.5 py-2.5 text-xs font-medium text-red-200">
              <ShieldAlert className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="relative">
            <label htmlFor="lock-password" className="sr-only">
              {t('auth.passwordPlaceholder')}
            </label>
            <input
              id="lock-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value)
                if (error) setError('')
              }}
              placeholder={t('auth.passwordPlaceholder')}
              autoComplete="current-password"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'lock-password-error' : undefined}
              autoFocus
              className="w-full rounded-2xl border border-white/20 bg-white/10 px-4 py-3.5 pr-14 text-base font-semibold text-white placeholder-navy-300 outline-none transition focus:border-[#1868FE] focus:bg-white/[0.14]"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-1 top-1/2 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-xl text-navy-300 hover:text-white"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
            </button>
          </div>

          <Button type="submit" full disabled={busy} className="min-h-[50px] text-base font-bold shadow-lg">
            {busy ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : t('auth.unlock')}
          </Button>
        </form>
      </div>

      <p className="text-center text-xs text-navy-300">{t('auth.sessionEnded')}</p>
    </div>
  )
}
