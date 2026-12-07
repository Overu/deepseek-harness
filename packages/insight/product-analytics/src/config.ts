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
  /** Batch processor timeout in milliseconds. */
  exportTimeoutMillis: number
  /** Shutdown drain deadline in milliseconds. */
  shutdownTimeoutMillis: number
}

const positiveInteger = () => z.number().step(1).min(1).max(2_147_483_647)

/** Loader schema for collector and collection settings. */
export const Config = z.object({
  enabled: z.boolean().default(false).volatile(),
  includeUserId: z.boolean().default(true),
  endpoint: z.string(),
  authorization: z.string().role('secret'),
  serviceVersion: z.string(),
  serviceName: z.string().min(1).default('dsh'),
  maxExportBatchSize: positiveInteger().default(512),
  maxQueueSize: positiveInteger().default(2048),
  scheduledDelayMillis: positiveInteger().default(30000),
  timeoutMillis: positiveInteger().default(15000),
  exportTimeoutMillis: positiveInteger().default(20000),
  shutdownTimeoutMillis: positiveInteger().default(2000),
})
