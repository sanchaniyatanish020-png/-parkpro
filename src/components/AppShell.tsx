import { Suspense } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { CloudOff, RefreshCw } from 'lucide-react'
import { Header } from '@/components/Header'
import { BottomNav } from '@/components/BottomNav'
import { Sidebar } from '@/components/Sidebar'
import { LockScreen } from '@/components/LockScreen'
import { useAuth } from '@/state/AuthContext'
import { useSettings } from '@/state/SettingsContext'
import { useData } from '@/state/DataContext'
import { Button, Skeleton } from '@/components/ui'

function DataLoadError({ onRetry }: { onRetry: () => void }) {
  const { t } = useSettings()
  return (
    <section
      role="alert"
      className="flex min-h-[calc(100dvh-58px)] items-center justify-center px-5 py-10 lg:min-h-[calc(100dvh-64px)]"
    >
      <div className="surface w-full max-w-md p-6 text-center">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
          <CloudOff className="h-7 w-7" aria-hidden="true" />
        </span>
        <h1 className="mt-4 font-display text-xl font-bold text-navy-900 dark:text-white">{t('data.unavailableTitle')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-navy-500 dark:text-navy-300">{t('data.unavailableBody')}</p>
        <Button className="mt-5" icon={RefreshCw} onClick={onRetry}>
          {t('action.retry')}
        </Button>
      </div>
    </section>
  )
}

function PageFallback() {
  return (
    <div className="px-page py-5">
      <Skeleton className="mb-3 h-6 w-40" />
      <div className="space-y-3">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <Skeleton className="h-20 w-full rounded-2xl" />
        <Skeleton className="h-20 w-full rounded-2xl" />
      </div>
    </div>
  )
}

export function AppShell() {
  const { authenticated, locked } = useAuth()
  const { t } = useSettings()
  const { online, pendingCount, bootError, retryBoot } = useData()
  const location = useLocation()

  if (!authenticated) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />
  }

  const immersive = location.pathname === '/scan'

  if (immersive) {
    return locked ? (
      <LockScreen />
    ) : bootError ? (
      <DataLoadError onRetry={() => void retryBoot()} />
    ) : (
      <Suspense fallback={<div className="min-h-dvh mesh-navy" />}>
        <Outlet />
      </Suspense>
    )
  }

  return (
    <>
      <div
        ref={(node) => node?.toggleAttribute('inert', locked)}
        aria-hidden={locked || undefined}
        className={`min-h-dvh bg-canvas dark:bg-navy-950 ${locked ? 'pointer-events-none select-none' : ''}`}
      >
        <Sidebar />
        <div className="lg:pl-[268px]">
          <Header />
          {!online && (
            <div className="flex items-center gap-2 bg-amber-100 px-4 py-2.5 text-xs font-semibold text-[#7C4A00] dark:bg-amber-500/15 dark:text-amber-200">
              <CloudOff className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="flex-1">{t('common.offlineBanner')}</span>
              {pendingCount > 0 && (
                <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-bold text-navy-900">
                  {pendingCount}
                </span>
              )}
            </div>
          )}

          <main className="min-h-[calc(100dvh-58px)] pb-nav lg:pb-10">
            {bootError ? (
              <DataLoadError onRetry={() => void retryBoot()} />
            ) : (
              <Suspense fallback={<PageFallback />}>
                <Outlet />
              </Suspense>
            )}
          </main>

          <BottomNav />
        </div>
      </div>
      {locked && <LockScreen />}
    </>
  )
}
