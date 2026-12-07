/** Approved Insight product analytics events. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { ProductEventMap } from '@deepseek-ai/dsh-client-product-analytics/types'

/** Unique identifier created when an analytics event occurs. */
export type InsightAnalyticsEventId = Branded<'InsightAnalyticsEventId'>

/** Event names and fields accepted by the Insight analytics service. */
export interface InsightEventMap {
  model_switch: ProductEventMap['model_switch']
}

/** Event submitted to the Host over the authenticated Remote. */
export type InsightAnalyticsEvent = {
  [K in keyof InsightEventMap]: {
    eventName: K
    attributes: InsightEventMap[K] & { user_id?: string }
    timestamp: number
    id: InsightAnalyticsEventId
  }
}[keyof InsightEventMap]
