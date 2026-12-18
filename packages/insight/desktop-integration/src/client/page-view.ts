/** Shared visibility-based product observations for Insight UI components. */
import { useEffect, useRef } from 'react'
import type {} from '@insight-ai/product-analytics/client'
import type { InsightPageView } from '@insight-ai/product-analytics/types'

export type { InsightPageView } from '@insight-ai/product-analytics/types'

/**
 * Observe one display per open surface and object, deferring hidden-document displays.
 * Attribute refreshes and background/foreground transitions do not repeat a display.
 * @param report - optional telemetry callback; unavailable collection is not retried.
 * @param view - displayed surface, or undefined when closed or not the active tab.
 * @param identity - private object identity when it differs from the exported target id.
 */
export function usePageView(
  report: ((view: InsightPageView) => void) | undefined, view: InsightPageView | undefined,
  identity: string | undefined = view?.target_id,
): void {
  const latest = useRef({ report, view })
  const seen = useRef<string | undefined>(undefined)
  useEffect(() => { latest.current = { report, view } })
  const key = view === undefined ? undefined : JSON.stringify([view.page_name, view.surface, identity])
  useEffect(() => {
    if (key === undefined) { seen.current = undefined; return }
    const show = (): void => {
      if (document.hidden || seen.current === key) return
      seen.current = key
      const current = latest.current
      if (current.view !== undefined) current.report?.(current.view)
    }
    show()
    document.addEventListener('visibilitychange', show)
    return () => { document.removeEventListener('visibilitychange', show) }
  }, [key])
}
