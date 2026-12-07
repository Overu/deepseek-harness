/** Insight event submission and compatibility with existing product interaction callbacks. */
import { Service, type Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { ProductEvent, ProductEventMap } from '@deepseek-ai/dsh-client-product-analytics/client'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@insight-ai/product-analytics/remote'
import type { InsightAnalyticsEvent, InsightAnalyticsEventId, InsightEventMap } from '../types.ts'
import type { InsightAccountApi } from '@insight-ai/desktop-integration/client'

declare module '@deepseek-ai/cordis' {
  interface Context { insightAnalytics: InsightAnalytics }
}

/** Browser event intake governed by the reconnecting Host collection policy. */
export class InsightAnalytics extends Service {
  static inject = ['remote', 'remote.insightAnalytics']
  private collecting = false
  private readonly submit: (event: InsightAnalyticsEvent) => Promise<void>

  /** @param ctx - authenticated browser context that owns this sender. */
  constructor(ctx: Context) {
    super(ctx, 'insightAnalytics')
    const bridge = (globalThis as typeof globalThis & { insightAccount?: InsightAccountApi }).insightAccount
    const account = bridge === undefined ? undefined : Promise.resolve().then(() => bridge.current()).catch((_error: unknown) => {
      ctx.logger.warn('Insight analytics could not read account information; user_id is unavailable')
      return null
    })
    this.submit = async (event) => {
      const userId = account === undefined ? undefined : (await account)?.userId
      if (ctx.fiber.uid === null) return
      const enriched = userId === undefined ? event : { ...event, attributes: { ...event.attributes, user_id: userId } }
      try { await ctx.remote.insightAnalytics.report(enriched) } catch (_error) {
        // Telemetry loss must not interrupt the interaction or retain data for reconnect.
      }
    }
    if (!('dshDesktop' in globalThis)) return
    const stream = ctx.remote.$stream<boolean>({
      name: 'Insight analytics policy', open: signal => ctx.remote.insightAnalytics.watchPolicy(signal),
      ended: () => new Error('Insight analytics policy stream ended'),
      carrierFailed: () => { this.collecting = false },
    })
    const consume = (async () => {
      for await (const frame of stream) { this.collecting = frame.value; frame.accept() }
    })().catch(() => { this.collecting = false })
    ctx.effect(() => async () => {
      this.collecting = false
      await stream.dispose()
      await consume
    })
  }

  /** Whether the Host policy currently permits new events. */
  get enabled(): boolean { return this.collecting }

  /**
   * Submit an approved event without blocking its interaction or retrying RPC failures.
   * @param eventName - registered event name.
   * @param attributes - fields declared for the event.
   * @param timestamp - occurrence time in Unix milliseconds; omitted uses the current time.
   */
  track<K extends keyof InsightEventMap>(
    eventName: K, attributes: InsightEventMap[K] & { user_id?: string }, timestamp: number = Date.now(),
  ): void {
    if (!this.enabled) return
    const event = { eventName, attributes, timestamp,
      id: brandString<InsightAnalyticsEventId>(randomUUID()) } as InsightAnalyticsEvent
    void this.submit(event)
  }
}

/** Adapts the existing product callback without changing its interaction consumers. */
export class ProductAnalyticsCompatibility extends Service implements Pick<Context['productAnalytics'], 'enabled' | 'track'> {
  static inject = ['insightAnalytics']

  /** @param ctx - scope owning the Insight sender and existing callback name. */
  constructor(ctx: Context) { super(ctx, 'productAnalytics') }

  /** Whether existing interaction callbacks may collect events. */
  get enabled(): boolean { return this.ctx.insightAnalytics.enabled }

  /**
   * Forward supported existing points; other product points are not collected.
   * @param eventName - existing product event name.
   * @param attributes - existing event fields.
   * @param timestamp - occurrence time; omitted uses the current time.
   */
  track<K extends keyof ProductEventMap>(eventName: K, attributes: ProductEventMap[K], timestamp: number = Date.now()): void {
    const event = { eventName, attributes, timestamp } as ProductEvent
    if (event.eventName === 'model_switch') this.ctx.insightAnalytics.track(event.eventName, event.attributes, timestamp)
  }
}
