/** Electron Main uses the same in-memory sender without creating a Host context. */
import { createRequire } from 'node:module'
import { DesktopPolicy } from './preference.ts'
import { InsightDelivery } from './delivery.ts'

/** Resolve a standard Logs endpoint into its Metrics sibling.
 * @param endpoint - configured Logs URL.
 * @param explicit - optional separately deployed Metrics URL.
 * @returns full Metrics URL.
 */
export function insightMetricsEndpoint(endpoint: string, explicit?: string): string {
  if (explicit) return explicit
  const url = new URL(endpoint)
  const normalized = url.pathname.replace(/\/+$/u, '')
  if (!normalized.endsWith('/v1/logs')) throw new TypeError('Insight requires an explicit Metrics endpoint for a nonstandard Logs endpoint')
  url.pathname = `${normalized.slice(0, -'/v1/logs'.length)}/v1/metrics`
  return url.toString()
}

function integer(name: string, fallback: number): number {
  const text = process.env[`DSH_INSIGHT_ANALYTICS_${name}`]
  if (text === undefined || text === '') return fallback
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) throw new TypeError(`Insight ${name} must be a positive integer`)
  return value
}

/**
 * Create Main telemetry when both deployment credentials are configured. The caller owns
 * shutdown and accepts loss of unexported records.
 * @param options - application version, environment and optional Electron user-data directory.
 * @returns a Main sender, or undefined when the collector has not been configured.
 */
export async function createInsightDesktopTelemetry(options: {
  serviceVersion: string
  environment?: string
  userData?: string
}): Promise<InsightDelivery | undefined> {
  const endpoint = process.env.DSH_INSIGHT_ANALYTICS_OTLP_URL
  const authorization = process.env.DSH_INSIGHT_ANALYTICS_AUTHORIZATION
  if (!endpoint || !authorization) return undefined
  if (!options.serviceVersion.trim()) throw new TypeError('Insight desktop telemetry requires an application version')
  const userData = options.userData ?? (createRequire(import.meta.url)('electron') as {
    app: { getPath(name: 'userData'): string }
  }).app.getPath('userData')
  const policy = new DesktopPolicy(userData, () => { sender.revoke() })
  const sender: InsightDelivery = await InsightDelivery.create({
    endpoint, authorization,
    metricsEndpoint: insightMetricsEndpoint(endpoint, process.env.DSH_INSIGHT_ANALYTICS_METRICS_URL),
    serviceName: process.env.DSH_INSIGHT_ANALYTICS_SERVICE_NAME || 'insight-desktop', serviceVersion: options.serviceVersion,
    ...(options.environment === undefined ? {} : { environment: options.environment }),
    policy, enabled: () => policy.canSend(), onWarning: (message) => { process.emitWarning(message) },
    maxQueueSize: integer('MAX_QUEUE_SIZE', 2048), maxQueueBytes: integer('MAX_QUEUE_BYTES', 16777216),
    maxExportAttempts: integer('MAX_EXPORT_ATTEMPTS', 3),
    maxExportBatchSize: integer('MAX_EXPORT_BATCH_SIZE', 512), maxRequestBytes: integer('MAX_REQUEST_BYTES', 4000000),
    maxContentBytes: integer('MAX_CONTENT_BYTES', 1048576),
    scheduledDelayMillis: integer('SCHEDULED_DELAY_MILLIS', 30000), timeoutMillis: integer('TIMEOUT_MILLIS', 15000),
    shutdownTimeoutMillis: integer('SHUTDOWN_TIMEOUT_MILLIS', 2000), retryDelayMillis: integer('RETRY_DELAY_MILLIS', 1000),
    retentionMillis: integer('RETENTION_MILLIS', 86400000), maxHistoryBytes: integer('MAX_HISTORY_BYTES', 2097152),
    sampleIntervalMillis: integer('SAMPLE_INTERVAL_MILLIS', 1000),
  })
  return sender
}
