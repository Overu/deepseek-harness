/** Browser-side observations of session opening and renderer performance. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { InsightMetricInput } from '../telemetry-types.ts'

type Report = (sample: InsightMetricInput) => void

/** Observe retained Session generations without retaining or starting any Session.
 * @param ctx - Client context owning subscriptions.
 * @param report - nonblocking metric sender.
 * @param enabled - whether collection is permitted.
 * @param policyVersion - changes whenever the collection policy changes.
 */
export function observeSessionLoads(ctx: Context, report: Report, enabled: () => boolean, policyVersion: () => number): void {
  ctx.inject(['sessions'], (child) => {
    const sessions = child.sessions
    const subscriptions = new Map<SessionId, { session: SessionFace; stop: () => void }>()
    const synchronize = (): void => {
      const list = sessions.list.getSnapshot()
      const present = new Set(list.ids)
      for (const [id, item] of subscriptions) {
        if (present.has(id) && sessions.binding(id)?.session === item.session) continue
        item.stop()
        subscriptions.delete(id)
      }
      for (const id of list.ids) {
        const session = sessions.binding(id)?.session
        if (session === undefined || subscriptions.has(id)) continue
        let started: number | undefined
        let startedVersion = 0
        const update = (): void => {
          const snapshot = session.getSnapshot()
          const state = snapshot.openState
          if (!enabled()) {
            started = undefined
          } else if (state === 'loading') {
            if (started === undefined || startedVersion !== policyVersion()) {
              started = performance.now()
              startedVersion = policyVersion()
            }
          } else if (state === 'open') {
            if (started !== undefined && startedVersion === policyVersion()) report({ name: 'session_load_ms', value: performance.now() - started,
              timestamp: Date.now(), attributes: { mode: snapshot.blank ? 'new' : 'resume' } })
            started = undefined
          } else {
            started = undefined
          }
        }
        const stop = session.subscribe(update)
        subscriptions.set(id, { session, stop })
        update()
      }
    }
    const stopList = sessions.list.subscribe(synchronize)
    synchronize()
    child.effect(() => () => {
      stopList()
      for (const item of subscriptions.values()) item.stop()
      subscriptions.clear()
    }, 'Insight session load observations')
  })
}

/** Sample visible renderer frames and report low-FPS windows until disposed.
 * @param intervalMillis - configured aggregation interval.
 * @param report - nonblocking metric sender.
 * @param route - bounded current panel category.
 * @param fpsThreshold - exclusive upper FPS limit for reporting a window median.
 * @returns a disposer that releases all browser listeners and timers.
 */
export function observeRendererPerformance(
  intervalMillis: number, report: Report, route: () => string, fpsThreshold: number,
): () => void {
  let frame: number | undefined
  let previous: number | undefined
  let intervals: number[] = []
  let currentRoute = route()
  const reconcileRoute = (): void => {
    const next = route()
    if (next === currentRoute) return
    currentRoute = next
    previous = undefined
    intervals = []
  }
  const visibilityChanged = (): void => {
    previous = undefined
    intervals = []
  }
  document.addEventListener('visibilitychange', visibilityChanged)
  const tick = (now: number): void => {
    reconcileRoute()
    if (document.hidden) {
      previous = undefined
    } else {
      if (previous !== undefined && now > previous) intervals.push(1000 / (now - previous))
      previous = now
    }
    frame = requestAnimationFrame(tick)
  }
  if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(tick)
  const timer = setInterval(() => {
    reconcileRoute()
    if (!document.hidden) {
      if (intervals.length > 0) {
        const sorted = intervals.sort((a, b) => a - b)
        const middle = Math.floor(sorted.length / 2)
        const right = sorted[middle]
        const left = sorted[middle - 1]
        if (right !== undefined) {
          const median = sorted.length % 2 === 0 && left !== undefined ? (left + right) / 2 : right
          if (median < fpsThreshold) {
            report({ name: 'render_fps_p50', value: median, timestamp: Date.now(), attributes: { route: currentRoute } })
          }
        }
      }
    }
    intervals = []
    previous = undefined
  }, intervalMillis)
  return () => {
    clearInterval(timer)
    if (frame !== undefined) cancelAnimationFrame(frame)
    document.removeEventListener('visibilitychange', visibilityChanged)
  }
}
