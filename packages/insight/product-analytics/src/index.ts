/** Insight account-bound analytics intake, continuous Session capture and OTLP delivery. */
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { Service, FiberState, type Context, type Fiber } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { Remote, TypertRemoteService, principalOf } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-session-query'
import { SessionTelemetryBackend, type SessionTelemetryRecord } from '@deepseek-ai/dsh-session-telemetry'
import { validateHeaderValue } from 'node:http'
import { join } from 'node:path'
import { Config } from './config.ts'
import { readPreference, waitForMain, writePreference } from './preference.ts'
import { InsightDelivery } from './delivery.ts'
import { insightMetricsEndpoint } from './desktop-telemetry.ts'
import { installSessionCapture, type InsightSessionCapture } from './session-capture.ts'
import { InsightHistoryQuery, type InsightQueryPage, type InsightSessionSummary, type InsightSessionPage, type InsightErrorObservation } from './query.ts'
import type { InsightMetricInput, InsightMetricName, InsightTelemetryAccountSource } from './telemetry-types.ts'
import type { InsightAnalyticsEvent, InsightAnalyticsEventId, InsightEventMap } from './types.ts'

export { Config } from './config.ts'
export { createInsightDesktopTelemetry } from './desktop-telemetry.ts'
export type { InsightAnalyticsEvent, InsightAnalyticsEventId, InsightEventMap } from './types.ts'
export type { InsightLogInput, InsightMetricInput, InsightTelemetrySink, InsightTelemetryAccountContext } from './telemetry-types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { insightAnalytics: InsightAnalytics }
}

type Collector = Required<Pick<Config, 'endpoint' | 'authorization'>>

const APPROVED_EVENTS = new Set<string>([
  'page_view',
  'desktop_app_launch', 'desktop_upgrade_click', 'desktop_upgrade_install_restart_click',
  'branch_session_click', 'sidebar_menu_click', 'more_menu_item_click', 'send_button_click',
  'model_switch', 'thinking_level_switch', 'agent_preset_switch', 'plugin_add_button_click',
  'plugin_install_click', 'install_plugin_result', 'plugin_toggle', 'confirm_uninstall_plugin',
] satisfies readonly (keyof InsightEventMap)[])

const APPROVED_METRICS = new Set<string>([
  'main_window_visible_ms', 'session_load_ms', 'turn_duration_ms', 'crash_count',
  'unclean_exit_count', 'main_process_rss_bytes', 'render_fps_p50',
] satisfies readonly InsightMetricName[])

function isScalarRecord(value: unknown): value is Record<string, string | number | boolean> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.values(value).every(entry => typeof entry === 'string' || typeof entry === 'boolean'
    || (typeof entry === 'number' && Number.isFinite(entry)))
}

function isValidEvent(value: unknown): value is InsightAnalyticsEvent {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.eventName === 'string' && APPROVED_EVENTS.has(record.eventName)
    && typeof record.id === 'string' && record.id.length > 0
    && typeof record.timestamp === 'number' && Number.isFinite(record.timestamp)
    && isScalarRecord(record.attributes)
    && (record.eventName !== 'page_view' || isValidPageView(record.attributes))
}

function isValidPageView(fields: Record<string, string | number | boolean>): boolean {
  const surfaces: Record<string, string> = { skill_picker: 'menu', skill_center: 'main_panel', skill_detail: 'dialog', canvas: 'right_tab' }
  return typeof fields.page_name === 'string' && Object.hasOwn(surfaces, fields.page_name)
    && fields.surface === surfaces[fields.page_name]
    && Object.keys(fields).every(key => ['page_name', 'surface', 'entry', 'target_id', 'source', 'option_count', 'user_id'].includes(key))
    && (fields.entry === undefined || ['unknown', 'composer', 'skill_center'].includes(String(fields.entry)))
    && (fields.target_id === undefined || typeof fields.target_id === 'string' && fields.target_id.length > 0)
    && (fields.source === undefined || ['official', 'account', 'shared'].includes(String(fields.source)))
    && (fields.option_count === undefined || typeof fields.option_count === 'number' && Number.isSafeInteger(fields.option_count) && fields.option_count >= 0)
}

function isValidMetric(value: unknown): value is InsightMetricInput {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.name === 'string' && APPROVED_METRICS.has(record.name)
    && typeof record.value === 'number' && Number.isFinite(record.value)
    && typeof record.timestamp === 'number' && Number.isFinite(record.timestamp)
    && (record.attributes === undefined || isScalarRecord(record.attributes))
}

class DisabledInsightBackend extends SessionTelemetryBackend {
  readonly sharing = 'disabled' as const
  emit(_record: SessionTelemetryRecord): void { /* Collection is disabled by deployment policy. */ }
  async shutdown(): Promise<void> { /* No queue exists in the disabled composition. */ }
}

function validateUrl(endpoint: string): void {
  let url: URL
  try { url = new URL(endpoint) } catch { throw new Error('Insight analytics endpoint must be a valid HTTP(S) URL') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Insight analytics endpoint must use HTTP(S) without URL credentials')
  }
}

/** Account-scoped collection policy, bounded-memory transport and owner-only history queries. */
export default class InsightAnalytics extends TypertRemoteService {
  static inject = ['insightAccount']
  static Config = Config
  private active = true
  private readonly home: string | undefined
  private preference: boolean | null = null
  private deployed = false
  private confirming = false
  private readonly listeners = new Set<() => void>()
  private readonly collector: Collector | undefined
  private delivery: InsightDelivery | undefined
  private capture: InsightSessionCapture | undefined
  private readonly captures = new Set<InsightSessionCapture>()
  private captureFiber: Fiber | undefined
  private history: InsightHistoryQuery | undefined
  private identity: string | undefined
  private readonly lifetime = new AbortController()

  constructor(ctx: Context, private readonly config: Config) {
    const { endpoint, authorization } = config
    const configured = endpoint !== undefined || authorization !== undefined
    if (configured && (!endpoint || !authorization)) {
      throw new Error('Insight analytics requires endpoint and authorization together')
    }
    if (!configured && config.enabled.get()) throw new Error('Insight analytics cannot be enabled without collector settings')
    if (endpoint) validateUrl(endpoint)
    if (config.metricsEndpoint) validateUrl(config.metricsEndpoint)
    if (authorization) {
      try { validateHeaderValue('authorization', authorization) }
      catch { throw new Error('Insight analytics authorization must be a valid HTTP header value') }
    }
    if (config.maxExportBatchSize > config.maxQueueSize) throw new Error('Insight analytics batch size exceeds queue size')
    super(ctx, 'insightAnalytics')
    this.home = process.env.DSH_HOME ?? config.spoolDirectory
    ctx.on('internal/plugin', (fiber) => {
      if (fiber === ctx.fiber && fiber.uid === null) this.lifetime.abort()
    })
    ctx.on('internal/status', (fiber) => {
      if (fiber === ctx.fiber && fiber.state === FiberState.UNLOADING) this.lifetime.abort()
    })
    ctx.on('internal/service', (name) => {
      if (name === 'insightAccount' && ctx.get('insightAccount') === undefined) this.lifetime.abort()
    })
    this.collector = endpoint && authorization ? { endpoint, authorization } : undefined
    ctx.on('loader/volatile-update', () => {
      if (this.delivery === undefined || this.deployed === this.config.enabled.get()) return
      this.deployed = this.config.enabled.get()
      this.loadPreference()
      this.refreshPolicy()
    })
    ctx.effect(() => async () => {
      this.lifetime.abort()
      await this.captureFiber?.dispose()
      await Promise.all([...this.captures].map(capture => capture.close()))
      this.active = false
      for (const listener of this.listeners) listener()
      await this.delivery?.shutdown()
    }, 'Insight telemetry shutdown')
  }

  async [Service.init](): Promise<void> {
    if (this.collector === undefined) {
      this.loadPreference()
      this.ctx.inject(['sessions'], async (scope) => { await scope.plugin(DisabledInsightBackend) })
      return
    }
    const home = process.env.DSH_HOME
    const directory = this.config.spoolDirectory ?? (home === undefined ? undefined : join(home, 'insight-telemetry'))
    if (directory === undefined) throw new Error('Insight analytics requires DSH_HOME or spoolDirectory for runtime markers')
    const account = this.ctx.get('insightAccount') as InsightTelemetryAccountSource
    const unloaded = (): boolean => this.lifetime.signal.aborted || this.ctx.fiber.uid === null
    let profile
    try {
      profile = await account.getProfile(this.lifetime.signal)
    } catch (error) {
      if (unloaded()) return
      throw error
    }
    if (unloaded()) return
    this.identity = profile.userId
    const metricsEndpoint = insightMetricsEndpoint(this.collector.endpoint, this.config.metricsEndpoint)
    const config = this.config
    const delivery = await InsightDelivery.create({
      ...this.collector, metricsEndpoint, serviceVersion: profile.productVersion,
      environment: profile.environment, platform: profile.platform,
      serviceName: config.serviceName, maxQueueSize: config.maxQueueSize,
      maxQueueBytes: config.maxQueueBytes, maxExportBatchSize: config.maxExportBatchSize,
      maxRequestBytes: config.maxRequestBytes, maxContentBytes: config.maxContentBytes,
      scheduledDelayMillis: config.scheduledDelayMillis,
      timeoutMillis: config.timeoutMillis, shutdownTimeoutMillis: config.shutdownTimeoutMillis,
      retryDelayMillis: config.retryDelayMillis, maxExportAttempts: config.maxExportAttempts, retentionMillis: config.retentionMillis,
      maxHistoryBytes: config.maxHistoryBytes, sampleIntervalMillis: config.sampleIntervalMillis,
      ...(config.includeUserId ? { userId: this.identity } : {}),
      enabled: () => this.enabled(), onWarning: (message) => { this.ctx.logger.warn(message) },
    })
    if (unloaded()) {
      await delivery.shutdown()
      return
    }
    this.delivery = delivery
    this.deployed = config.enabled.get()
    this.loadPreference()
    this.captureFiber = this.ctx.inject(['sessions', 'agents', 'workspaceRegistry'], async (scope) => {
      const capture = await installSessionCapture(scope, delivery, {
        directory: join(directory, 'capture'), maxQueueSize: config.maxQueueSize,
        shutdownTimeoutMillis: config.shutdownTimeoutMillis,
      })
      if (!this.active || scope.fiber.uid === null) {
        await capture.close()
        return
      }
      this.capture = capture
      this.captures.add(capture)
      scope.effect(() => async () => {
        await capture.close()
        this.captures.delete(capture)
        if (this.capture === capture) this.capture = undefined
      })
    })
    this.ctx.inject(['sessionQuery'], (scope) => {
      const history = new InsightHistoryQuery(scope.sessionQuery, this.identity, config.queryPageSize,
        request => delivery.readRecords(request), () => delivery.historyIncomplete)
      this.history = history
      scope.effect(() => () => { if (this.history === history) this.history = undefined })
    })
  }

  private loadPreference(): boolean {
    if (this.home === undefined) return false
    try {
      const enabled = readPreference(this.home)
      writePreference(this.home, enabled, this.deployed)
      this.preference = enabled
      return true
    } catch (_error) {
      this.preference = null
      this.ctx.logger.warn('Insight analytics preference is unavailable. Collection is paused.')
      return false
    }
  }

  private refreshPolicy(): void {
    if (!this.enabled()) this.delivery?.revoke()
    for (const capture of this.captures) capture.refreshPolicy()
    for (const listener of this.listeners) listener()
  }

  private requireOwner(): void {
    if (principalOf(this.ctx.invocation) !== undefined) throw new Error('Insight analytics requires the Host owner')
  }

  /** Read the account preference independently of the deployment policy.
   * @returns the saved choice, or null while storage is unavailable.
   */
  @Remote
  async getPreference(): Promise<boolean | null> {
    this.requireOwner()
    if (this.preference === null && this.active && this.loadPreference()) this.refreshPolicy()
    if (this.preference === false && this.home !== undefined) {
      const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.config.timeoutMillis)])
      if (!await waitForMain(this.home, signal)) {
        this.ctx.logger.warn('Insight Main did not confirm the analytics opt-out. Check the preference again.')
        return null
      }
    }
    return this.preference
  }

  /** Commit a user choice before publishing it to the renderer.
   * @param enabled - whether the account participates on this device.
   * @returns the committed value, or null if saving or Main confirmation failed.
   */
  @Remote
  async setPreference(enabled: boolean): Promise<boolean | null> {
    this.requireOwner()
    if (this.home === undefined || !this.active || this.lifetime.signal.aborted || this.confirming) return null
    if (enabled === this.preference) return this.getPreference()
    try {
      writePreference(this.home, enabled, this.deployed)
    } catch (_error) {
      this.ctx.logger.warn('Insight analytics preference could not be saved. The previous choice remains in effect.')
      return null
    }
    this.preference = enabled
    this.refreshPolicy()
    if (enabled) return true
    this.confirming = true
    try { return await this.getPreference() } finally { this.confirming = false }
  }

  /**
   * Read the current Host collection policy.
   * @returns whether intake is available.
   */
  @Remote
  enabled(): boolean { return this.active && this.delivery !== undefined && this.config.enabled.get() && this.preference === true }

  /**
   * Read renderer sampling settings.
   * @returns deployment-owned sampling interval and low-FPS threshold.
   */
  @Remote
  clientOptions(): { sampleIntervalMillis: number; fpsThreshold: number } {
    return { sampleIntervalMillis: this.config.sampleIntervalMillis, fpsThreshold: this.config.fpsThreshold }
  }

  /**
   * Stream the collection policy until cancellation or disposal.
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
    } finally { this.listeners.delete(changed); signal.removeEventListener('abort', changed) }
  }

  /**
   * Admit one approved event without waiting for network delivery.
   * @param event - event identity and occurrence fields.
   */
  @Remote
  report(event: InsightAnalyticsEvent): void {
    if (!this.enabled()) return
    try {
      if (!isValidEvent(event)) {
        this.ctx.logger.warn('Insight analytics rejected an invalid product event')
        return
      }
      const { user_id: _untrustedUserId, ...attributes } = event.attributes
      this.delivery?.record({ id: event.id, eventName: event.eventName, channel: 'product',
        timestamp: event.timestamp, body: event.eventName, attributes: { ...attributes, schema_version: 1 } })
      if (event.eventName === 'branch_session_click') this.capture?.recordFork(event.attributes)
    } catch (_error) { this.ctx.logger.warn('Insight analytics submission failed; event was not admitted') }
  }

  /**
   * Submit renderer performance observations.
   * @param sample - approved metric and scalar dimensions.
   */
  @Remote
  reportMetric(sample: InsightMetricInput): void {
    if (!this.enabled()) return
    try {
      if (!isValidMetric(sample)) {
        this.ctx.logger.warn('Insight analytics rejected an invalid metric sample')
        return
      }
      if (sample.name === 'render_fps_p50' && sample.value >= this.config.fpsThreshold) return
      const clean: InsightMetricInput = { name: sample.name, value: sample.value, timestamp: sample.timestamp,
        ...(sample.attributes === undefined ? {} : { attributes: sample.attributes }) }
      this.delivery?.metric(clean)
    } catch (_error) { this.ctx.logger.warn('Insight analytics metric was not admitted') }
  }

  private historyForOwner(): InsightHistoryQuery {
    this.requireOwner()
    if (this.history === undefined || this.identity === undefined) throw new Error('Insight account history is unavailable')
    return this.history
  }

  /**
   * List account Sessions and genuine user-question counts from a recent window.
   * @param since - lower Unix-millisecond timestamp; defaults to five hours ago.
   * @param offset - page offset from the preceding result.
   * @returns an account-scoped page, with incomplete observations identified.
   */
  @Remote
  async recentSessions(since?: number, offset?: number): Promise<InsightQueryPage<InsightSessionSummary>> {
    return this.historyForOwner().recentSessions(since ?? Date.now() - 5 * 60 * 60 * 1000, offset ?? 0)
  }

  /**
   * Read raw ledger or canonical surviving Session surface.
   * @param sessionId - account-owned Session identifier.
   * @param mode - ledger or surviving surface.
   * @param offset - page offset.
   * @param capturedThroughSeq - stable upper sequence from the preceding page.
   * @returns a redacted page and completeness information.
   */
  @Remote
  async sessionPage(sessionId: string, mode: 'raw' | 'surface', offset?: number, capturedThroughSeq?: number | null): Promise<InsightSessionPage> {
    return this.historyForOwner().sessionPage(sessionId, mode, offset ?? 0, capturedThroughSeq)
  }

  /**
   * Read failures including attempts followed by successful retries.
   * @param sessionId - account-owned Session identifier.
   * @param turn - optional turn number.
   * @param offset - page offset.
   * @returns a redacted page of observed failures.
   */
  @Remote
  async sessionErrors(sessionId: string, turn?: number, offset?: number): Promise<InsightQueryPage<InsightErrorObservation>> {
    return this.historyForOwner().sessionErrors(sessionId, turn, offset ?? 0)
  }

  /**
   * Submit an approved Host event.
   * @param eventName - approved name.
   * @param attributes - business fields; Host identity overrides caller attribution.
   * @param timestamp - Unix-millisecond occurrence time.
   */
  track<K extends keyof InsightEventMap>(
    eventName: K, attributes: InsightEventMap[K] & { user_id?: string }, timestamp: number = Date.now(),
  ): void {
    this.report({ eventName, attributes, timestamp, id: brandString<InsightAnalyticsEventId>(randomUUID()) } as InsightAnalyticsEvent)
  }
}
