/** Insight-owned Logs, Metrics and capture interfaces, independent of transport. */
import type { InsightAnalyticsEventId } from './types.ts'

/** Scalar dimensions accepted by the Insight collector. */
export type InsightTelemetryAttributes = Readonly<Record<string, string | number | boolean>>

/** Trusted account state copied by a Main-process observer at occurrence, never accepted from a Remote caller. */
export interface InsightTelemetryAccountContext {
  readonly userId?: string
  readonly environment: string
}

/** Account and application facts provided by the existing Host account service. */
export interface InsightTelemetryAccountProfile {
  readonly userId: string
  readonly environment: string
  readonly productVersion: string
  readonly platform: string
}

/** Host-only account reader; credentials never enter the telemetry sender. */
export interface InsightTelemetryAccountSource {
  /**
   * Read the current Main-owned account and application facts through private IPC.
   * @param signal - cancellation for this request.
   * @returns authenticated account identity and application facts.
   */
  getProfile(signal?: AbortSignal): Promise<InsightTelemetryAccountProfile>
}

/** A complete content or lifecycle record handed to the bounded-memory sender. */
export interface InsightLogInput {
  readonly id?: InsightAnalyticsEventId
  readonly eventName: string
  readonly channel: 'product' | 'session' | 'runtime'
  readonly timestamp: number
  /** Event content; omitted when the event name and attributes fully describe the observation. */
  readonly body?: unknown
  readonly attributes?: InsightTelemetryAttributes
}

/** Metrics approved for the Insight desktop composition. */
export type InsightMetricName = 'main_window_visible_ms' | 'session_load_ms' | 'turn_duration_ms'
  | 'crash_count' | 'unclean_exit_count' | 'main_process_rss_bytes' | 'render_fps_p50'

/** One observed sample; no sample represents an unobserved or unsupported value. */
export interface InsightMetricInput {
  readonly id?: InsightAnalyticsEventId
  readonly name: InsightMetricName
  readonly value: number
  readonly timestamp: number
  readonly attributes?: InsightTelemetryAttributes
}

/** Synchronous nonblocking intake owned by the Host analytics service. */
export interface InsightTelemetrySink {
  /** Whether deployment policy currently accepts observations. */
  enabled(): boolean
  /** Queue one observation without awaiting disk or network work. @param record - immutable captured observation. */
  record(record: InsightLogInput): void
  /** Queue one approved numeric sample. @param sample - observed metric value and dimensions. */
  metric(sample: InsightMetricInput): void
  /** Read the account fixed for this Host lifetime. @returns business identity, when available. */
  userId(): string | undefined
}

/** Limits selected by the capture owner rather than hidden in observers. */
export interface InsightCaptureOptions {
  readonly directory: string
  readonly maxQueueSize: number
  readonly shutdownTimeoutMillis: number
}
