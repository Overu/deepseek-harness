import { useEffect, useState, useSyncExternalStore } from 'react'
import type { MemberQuota } from './members'
import type { CollaborationView } from './view'
import pointIcon from '../../legacy/src/assets/images/point.png'
import { canvasQuotaCopy as copy } from '../locales'
import { collaborationPillClass } from './headerStyles'

/** Show the owner's generation allowance for this collaborator, scoped to the active canvas. */
export function MemberQuotaBadge({ collaboration }: { collaboration: CollaborationView }) {
  const { connected } = useSyncExternalStore(collaboration.subscribe, collaboration.getState)
  const [result, setResult] = useState<{ collaboration: CollaborationView; value: MemberQuota | null } | null>(null)
  useEffect(() => {
    if (!connected) return
    let current = true
    let fetching = false
    const refresh = async () => {
      if (fetching || document.hidden) return
      fetching = true
      try {
        const value = await collaboration.quota()
        if (current) setResult({ collaboration, value })
      } catch {
        if (current) setResult({ collaboration, value: null })
      } finally {
        fetching = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 30_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      current = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [collaboration, connected])

  const quota = result?.collaboration === collaboration ? result.value : undefined
  let label: string = copy.loading
  if (!connected || quota === null) label = copy.unavailable
  else if (quota?.ownerPointsExhausted) label = copy.exhausted
  else if (quota?.quotaMode === 'UNLIMITED') label = copy.unlimited
  else if (quota?.limitPoints != null && quota.remainingPoints != null) label = `${quota.remainingPoints.toLocaleString()} / ${quota.limitPoints.toLocaleString()}`
  return (
    <div
      role='status'
      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap tabular-nums ${collaborationPillClass}`}
      data-owner-exhausted={(connected && quota?.ownerPointsExhausted) || undefined}
      aria-label={`${copy.label}${label}`}
    >
      <img width='16' height='16' src={pointIcon} alt='' />
      <span>{label}</span>
      <span className='rounded-md border border-white/20 px-1 text-xs'>{copy.scope}</span>
    </div>
  )
}
