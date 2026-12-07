/** Insight product analytics intake and OTLP delivery. */
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { type Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { EventLogReporter } from '@deepseek-ai/dsh-otel'
import { validateHeaderValue } from 'node:http'
import { Config } from './config.ts'
import type { InsightAnalyticsEvent, InsightAnalyticsEventId, InsightEventMap } from './types.ts'

export { Config } from './config.ts'
export type { InsightAnalyticsEvent, InsightAnalyticsEventId, InsightEventMap } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { insightAnalytics: InsightAnalytics }
}

type Collector = Required<Pick<Config, 'endpoint' | 'authorization' | 'serviceVersion'>>

/** Insight analytics intake, policy, and independently owned OTLP queue. */
export default class InsightAnalytics extends TypertRemoteService {
  static inject = ['otel']
  static Config = Config
  private active = true
  private readonly listeners = new Set<() => void>()
  private reporter: EventLogReporter | undefined
  private readonly collector: Collector | undefined

  constructor(ctx: Context, private readonly config: Config) {
    const { endpoint, authorization, serviceVersion } = config
    const configured = endpoint !== undefined || authorization !== undefined || serviceVersion !== undefined
    if (configured && (!endpoint || !authorization || !serviceVersion)) {
      throw new Error('Insight analytics requires endpoint, authorization, and serviceVersion together')
    }
    if (!configured && config.enabled.get()) throw new Error('Insight analytics cannot be enabled without collector settings')
    if (endpoint) {
      let url: URL
      try { url = new URL(endpoint) } catch { throw new Error('Insight analytics endpoint must be a valid HTTP(S) URL') }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('Insight analytics endpoint must use HTTP(S) without URL credentials')
      }
    }
    if (authorization) {
      try { validateHeaderValue('authorization', authorization) }
      catch { throw new Error('Insight analytics authorization must be a valid HTTP header value') }
    }
    if (config.maxExportBatchSize > config.maxQueueSize) throw new Error('Insight analytics batch size exceeds queue size')
    super(ctx, 'insightAnalytics')
    this.collector = endpoint && authorization && serviceVersion ? { endpoint, authorization, serviceVersion } : undefined
    ctx.on('loader/volatile-update', () => { for (const listener of this.listeners) listener() })
    ctx.effect(() => async () => {
      this.active = false
      for (const listener of this.listeners) listener()
      if (this.reporter === undefined) return
      const cancellation = new AbortController()
      const timer = setTimeout(() => {
        ctx.logger.warn('Insight analytics shutdown deadline exceeded; pending events may be lost')
        cancellation.abort()
      }, config.shutdownTimeoutMillis)
      try { await this.reporter.shutdown(cancellation.signal) } finally { clearTimeout(timer) }
    })
  }

  /**
   * Read the effective Host collection policy.
   * @returns whether new events are accepted by the current policy.
   */
  @Remote
  enabled(): boolean { return this.active && this.collector !== undefined && this.config.enabled.get() }

  /**
   * Stream the current collection policy until cancellation or disposal.
   * @param signal - subscriber lifetime.
   * @returns policy values as configuration changes.
   */
  @Remote({ mode: 'stream' })
  async *watchPolicy(signal: AbortSignal): AsyncIterable<boolean> {
    let update = Promise.withResolvers<void>()
    const changed = (): void => { update.resolve() }
    this.listeners.add(changed)
    signal.addEventListener('abort', changed, { once: true })
    try {
      while (this.active && !signal.aborted) {
        yield this.enabled()
        await update.promise
        update = Promise.withResolvers<void>()
      }
    } finally {
      this.listeners.delete(changed)
      signal.removeEventListener('abort', changed)
    }
  }

  /**
   * Accept one approved event without waiting for collector delivery.
   * @param event - event with an identifier assigned at occurrence.
   * @returns after local queue admission, without a delivery acknowledgement.
   */
  @Remote
  report(event: InsightAnalyticsEvent): void {
    const collector = this.collector
    if (collector === undefined || !this.enabled()) return
    try {
      const attributes = { ...event.attributes, 'log.record.uid': event.id, schema_version: 1 }
      if (!this.config.includeUserId) delete attributes.user_id
      this.getReporter(collector).emit({
        eventName: event.eventName, body: event.eventName, timestamp: event.timestamp,
        attributes,
      })
    } catch {
      this.ctx.logger.warn('Insight analytics submission failed; event was dropped')
    }
  }

  private getReporter(collector: Collector): EventLogReporter {
    if (this.reporter !== undefined) return this.reporter
    const config = this.config
    const { endpoint, authorization, serviceVersion } = collector
    this.reporter = this.ctx.otel.createEventReporter({
      exporter: { url: endpoint, headers: { authorization }, timeoutMillis: config.timeoutMillis },
      resourceAttributes: { 'service.name': config.serviceName, 'service.version': serviceVersion },
      scope: { name: '@insight-ai/product-analytics' },
      processor: {
        maxExportBatchSize: config.maxExportBatchSize, maxQueueSize: config.maxQueueSize,
        scheduledDelayMillis: config.scheduledDelayMillis, exportTimeoutMillis: config.exportTimeoutMillis,
      },
      onFailure: () => { this.ctx.logger.warn('Insight analytics export failed; events may be lost') },
    })
    return this.reporter
  }

  /**
   * Submit an approved Host event without blocking the caller.
   * @param eventName - approved event name.
   * @param attributes - approved event fields.
   * @param timestamp - occurrence time in Unix milliseconds.
   */
  track<K extends keyof InsightEventMap>(
    eventName: K, attributes: InsightEventMap[K] & { user_id?: string }, timestamp: number = Date.now(),
  ): void {
    if (!this.enabled()) return
    const event = { eventName, attributes, timestamp,
      id: brandString<InsightAnalyticsEventId>(randomUUID()) } as InsightAnalyticsEvent
    this.report(event)
  }
}
