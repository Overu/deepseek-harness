/** Deployment settings for Insight product analytics. */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** Collector settings and the live collection policy. */
export interface Config {
  /** Current collection policy. */
  enabled: Volatile<boolean>
  /** Include an available user_id in exported records; false omits it. */
  includeUserId: boolean
  /** Full OTLP/HTTP logs URL. */
  endpoint?: string
  /** Full OTLP/HTTP Metrics URL; omitted derives /v1/metrics from a standard Logs URL. */
  metricsEndpoint?: string
  /** Account-local persistent telemetry directory; omitted uses DSH_HOME. */
  spoolDirectory?: string
  /** HTTP authorization header for the collector. */
  authorization?: string
  /** Running application version. */
  serviceVersion?: string
  /** OTLP resource service name. */
  serviceName: string
  /** Maximum records in one batch. */
  maxExportBatchSize: number
  /** Maximum records awaiting export. */
  maxQueueSize: number
  /** Partial batch delay in milliseconds. */
  scheduledDelayMillis: number
  /** HTTP export timeout in milliseconds. */
  timeoutMillis: number
  /** Shutdown drain deadline in milliseconds. */
  shutdownTimeoutMillis: number
  /** Maximum UTF-8 bytes awaiting durable export. */
  maxQueueBytes: number
  /** Maximum uncompressed HTTP request bytes, including its envelope. */
  maxRequestBytes: number
  /** Delay between retry attempts after an unknown or rejected export. */
  retryDelayMillis: number
  /** Interval for renderer/Main sampling. */
  sampleIntervalMillis: number
  /** Report renderer FPS only when the window median is below this value. */
  fpsThreshold: number
  /** Interval for canonical Session reconciliation. */
  reconcileIntervalMillis: number
  /** Maximum bytes in one content fragment. */
  maxContentBytes: number
  /** Retention of operational records used by authenticated queries. */
  retentionMillis: number
  /** Maximum bytes retained for operational history. */
  maxHistoryBytes: number
  /** Maximum records returned by one query page. */
  queryPageSize: number
}

const positiveInteger = () => z.number().step(1).min(1).max(2_147_483_647)

/** Loader schema for collector and collection settings. */
export const Config = z.object({
  enabled: z.boolean().default(false).volatile(),
  includeUserId: z.boolean().default(true),
  endpoint: z.string(),
  metricsEndpoint: z.string(),
  spoolDirectory: z.string(),
  authorization: z.string().role('secret'),
  serviceVersion: z.string(),
  serviceName: z.string().min(1).default('dsh'),
  maxExportBatchSize: positiveInteger().default(512),
  maxQueueSize: positiveInteger().default(2048),
  scheduledDelayMillis: positiveInteger().default(30000),
  timeoutMillis: positiveInteger().default(15000),
  shutdownTimeoutMillis: positiveInteger().default(2000),
  maxQueueBytes: positiveInteger().default(268435456),
  maxRequestBytes: positiveInteger().default(4000000),
  retryDelayMillis: positiveInteger().default(1000),
  sampleIntervalMillis: z.number().step(1).min(100).max(60000).default(1000),
  fpsThreshold: z.number().min(1).max(1000).default(30),
  reconcileIntervalMillis: positiveInteger().default(30000),
  maxContentBytes: positiveInteger().default(1048576),
  retentionMillis: positiveInteger().default(86400000),
  maxHistoryBytes: positiveInteger().default(67108864),
  queryPageSize: z.number().step(1).min(1).max(1000).default(200),
})
