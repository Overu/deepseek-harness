/** Insight event submission and compatibility with existing product interaction callbacks. */
import { Service, type Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { ProductEvent, ProductEventMap } from '@deepseek-ai/dsh-client-product-analytics/client'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@insight-ai/product-analytics/remote'
import type { InsightAnalyticsEvent, InsightAnalyticsEventId, InsightEventMap } from '../types.ts'
import type { InsightMetricInput } from '../telemetry-types.ts'
import { observeRendererPerformance, observeSessionLoads } from './metrics.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { insightAnalytics: InsightAnalytics }
}

/** Browser event intake governed by the reconnecting Host collection policy. */
export class InsightAnalytics extends Service {
  static inject = ['remote', 'remote.insightAnalytics']
  private collecting = false
  private policyVersion = 0
  private readonly policyListeners = new Set<(enabled: boolean) => void>()
  private readonly policyFrameListeners = new Set<(available: boolean) => void>()
  private readonly submit: (event: InsightAnalyticsEvent) => Promise<void>

  /** @param ctx - authenticated browser context that owns this sender. */
  constructor(ctx: Context) {
    super(ctx, 'insightAnalytics')
    this.submit = async (event) => {
      const policyVersion = this.policyVersion
      if (!this.enabled || this.policyVersion !== policyVersion || ctx.fiber.uid === null) return
      try { await ctx.remote.insightAnalytics.report(event) } catch (_error) {
        // Telemetry loss must not interrupt the interaction or retain data for reconnect.
      }
    }
    if (!('dshDesktop' in globalThis)) return
    const stream = ctx.remote.$stream<boolean>({
      name: 'Insight analytics policy', open: signal => ctx.remote.insightAnalytics.watchPolicy(signal),
      ended: () => new Error('Insight analytics policy stream ended'),
      carrierFailed: () => { this.setCollecting(false); this.notifyPolicyFrame(false) },
    })
    const consume = (async () => {
      for await (const frame of stream) {
        this.setCollecting(frame.value)
        this.notifyPolicyFrame(true)
        frame.accept()
      }
    })().catch(() => { this.setCollecting(false); this.notifyPolicyFrame(false) })
    ctx.effect(() => async () => {
      this.setCollecting(false)
      await stream.dispose()
      await consume
    })
    let stopPerformance: (() => void) | undefined
    const collect = (enabled: boolean): void => {
      const version = this.policyVersion
      stopPerformance?.()
      stopPerformance = undefined
      if (!enabled) return
      void ctx.remote.insightAnalytics.clientOptions().then((result) => {
        if (version !== this.policyVersion || !this.collecting || ctx.fiber.uid === null) return
        if (!result.ok) {
          ctx.logger.warn('Insight renderer metrics configuration is unavailable; sampling is disabled')
          return
        }
        const { sampleIntervalMillis, fpsThreshold } = result.value
        if (!Number.isSafeInteger(sampleIntervalMillis) || sampleIntervalMillis < 1
          || !Number.isFinite(fpsThreshold) || fpsThreshold <= 0) {
          ctx.logger.warn('Insight renderer metrics configuration is invalid; sampling is disabled')
          return
        }
        stopPerformance?.()
        stopPerformance = observeRendererPerformance(sampleIntervalMillis, (sample) => { this.metric(sample) }, () => {
          const panel = ctx.get('layout')?.panelInfo.getSnapshot().activePanelId
          return panel === null || panel === undefined ? 'conversation' : 'other'
        }, fpsThreshold)
      }).catch((_error: unknown) => {
        if (version !== this.policyVersion || !this.collecting || ctx.fiber.uid === null) return
        ctx.logger.warn('Insight renderer metrics configuration is unavailable; sampling is disabled')
      })
    }
    this.policyListeners.add(collect)
    if (this.collecting) collect(true)
    ctx.effect(() => () => { this.policyVersion++; this.policyListeners.delete(collect); stopPerformance?.() }, 'Insight renderer metrics')
    observeSessionLoads(ctx, (sample) => { this.metric(sample) }, () => this.enabled, () => this.policyVersion)
  }

  private setCollecting(enabled: boolean): void {
    if (this.collecting === enabled) return
    this.collecting = enabled
    this.policyVersion++
    for (const listener of this.policyListeners) listener(enabled)
  }

  /** Whether the Host policy currently permits new events. */
  get enabled(): boolean { return this.collecting }

  private notifyPolicyFrame(available: boolean): void {
    for (const listener of this.policyFrameListeners) listener(available)
  }

  /** Subscribe to Host policy availability and frames.
   * @param listener - change callback.
   * @returns unsubscribe callback.
   */
  onPolicyFrame(listener: (available: boolean) => void): () => void {
    this.policyFrameListeners.add(listener)
    return () => { this.policyFrameListeners.delete(listener) }
  }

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

  /** Submit an observed metric without blocking the measured interaction.
   * @param sample - numeric sample with the occurrence timestamp.
   */
  metric(sample: InsightMetricInput): void {
    if (!this.enabled) return
    const policyVersion = this.policyVersion
    void Promise.resolve().then(async () => {
      if (!this.enabled || this.policyVersion !== policyVersion || this.ctx.fiber.uid === null) return
      await this.ctx.remote.insightAnalytics.reportMetric(sample)
    }).catch((_error: unknown) => {
      // An unavailable metrics endpoint must not interrupt the UI.
    })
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
    const clean = <T extends Record<string, unknown>>(value: T): T =>
      Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
    switch (event.eventName) {
      case 'sidebar_menu_click':
        this.ctx.insightAnalytics.track(event.eventName, { menu_name: event.attributes.menu_name }, timestamp)
        return
      case 'desktop_upgrade_click':
      case 'desktop_upgrade_install_restart_click':
      case 'plugin_add_button_click':
        this.ctx.insightAnalytics.track(event.eventName, {}, timestamp)
        return
      case 'branch_session_click':
      case 'more_menu_item_click':
      case 'send_button_click':
      case 'model_switch':
      case 'thinking_level_switch':
      case 'agent_preset_switch':
      case 'plugin_install_click':
      case 'install_plugin_result':
      case 'plugin_toggle':
      case 'confirm_uninstall_plugin':
        this.ctx.insightAnalytics.track(event.eventName, clean(event.attributes), timestamp)
        return
      default:
        return
    }
  }
}
