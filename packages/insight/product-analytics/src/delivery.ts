/** Disk-first OTLP delivery with stable identities and recoverable per-instance queues. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { InsightAnalyticsEventId } from './types.ts'
import type {
  InsightLogInput, InsightMetricInput, InsightTelemetryAccountContext, InsightTelemetryAttributes, InsightTelemetrySink,
} from './telemetry-types.ts'
import { redactInsightTelemetry } from './redaction.ts'

/** Validated deployment choices for the durable sender. */
export interface InsightDeliveryOptions {
  readonly directory: string
  readonly endpoint: string
  readonly metricsEndpoint: string
  readonly authorization: string
  readonly serviceVersion: string
  readonly serviceName: string
  readonly environment?: string
  readonly platform?: string
  readonly maxQueueSize: number
  readonly maxQueueBytes: number
  readonly maxExportBatchSize: number
  readonly maxRequestBytes: number
  readonly maxContentBytes?: number
  readonly scheduledDelayMillis: number
  readonly timeoutMillis: number
  readonly shutdownTimeoutMillis: number
  readonly retryDelayMillis: number
  readonly retentionMillis: number
  readonly maxHistoryBytes: number
  readonly userId?: string
  readonly enabled: () => boolean
  readonly onWarning: (message: string) => void
  readonly sampleIntervalMillis?: number
}

type ResourceSnapshot = Readonly<Record<string, string>>
interface CapturedContext { readonly resource: ResourceSnapshot; readonly attributes: InsightTelemetryAttributes }
type LogEntry = { version: 1; kind: 'log'; id: string; input: InsightLogInput; resource?: ResourceSnapshot }
type MetricEntry = { version: 1; kind: 'metric'; id: string; input: InsightMetricInput; resource?: ResourceSnapshot }
type Entry = LogEntry | MetricEntry
interface Pending { entry: Entry; bytes: number; durable: Promise<void>; ready: boolean }
type JsonObject = Record<string, unknown>
type SequenceRange = [number, number]
interface CanonicalAck { key: string; seq: number }
type HealthChannel = InsightLogInput['channel'] | 'metrics'
type FailureReason = 'queue-full' | 'storage' | 'http' | 'network' | 'timeout' | 'shutdown'
  | 'partial' | 'invalid-response' | 'request-limit'
interface HealthCounter {
  name: 'otlp_export_failed' | 'otlp_export_dropped'
  channel: HealthChannel
  reason: FailureReason
  value: number
  context: CapturedContext
}

const COMMON_ATTRIBUTES = new Set([
  'user_id', 'environment', 'app_version', 'platform', 'client_type', 'service.name', 'service.version',
  'deployment.environment.name', 'deployment.environment', 'os.type', 'app.platform', 'metadata.incomplete',
  'user.id', 'enduser.id', 'service.environment', 'os.platform', 'app.version',
])
const LEGACY_RESOURCE: ResourceSnapshot = Object.freeze({
  'service.name': 'unknown', 'service.version': 'unknown', 'deployment.environment.name': 'unknown',
  'os.type': 'unknown', 'app.platform': 'unknown',
})

function accountAttributes(userId?: string): InsightTelemetryAttributes {
  return userId === undefined ? {} : { user_id: userId }
}

function stripCommonAttributes(input: InsightTelemetryAttributes = {}, keepTrusted = false): InsightTelemetryAttributes {
  return Object.fromEntries(Object.entries(input).filter(([key]) => !COMMON_ATTRIBUTES.has(key)
    || (keepTrusted && (key === 'user_id' || key === 'metadata.incomplete'))))
}

function recordAttributes(input: InsightTelemetryAttributes = {}): InsightTelemetryAttributes {
  return stripCommonAttributes(input, true)
}

function resourceSnapshot(value: unknown): value is ResourceSnapshot {
  return object(value) && Object.values(value).every(item => typeof item === 'string')
    && Object.keys(LEGACY_RESOURCE).every(key => typeof value[key] === 'string' && value[key].length > 0)
}

function legacyEntry(entry: Entry): Entry {
  const previous = entry.input.attributes ?? {}
  const userId = typeof previous.user_id === 'string' ? previous.user_id : undefined
  const attributes = { ...Object.fromEntries(Object.entries(previous).filter(([key]) => !COMMON_ATTRIBUTES.has(key))),
    ...accountAttributes(userId), 'metadata.incomplete': true }
  return entry.kind === 'log' ? { version: 1, kind: 'log', id: entry.id, resource: LEGACY_RESOURCE, input: { ...entry.input, attributes } }
    : { version: 1, kind: 'metric', id: entry.id, resource: LEGACY_RESOURCE, input: { ...entry.input, attributes } }
}

class DeliveryFailure extends Error {
  constructor(readonly reason: FailureReason, message: string, options?: ErrorOptions) { super(message, options) }
}

function object(value: unknown): value is JsonObject { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function missing(error: unknown): boolean { return object(error) && error.code === 'ENOENT' }
function fileId(id: string): string { return `${createHash('sha256').update(id).digest('hex')}.json` }
function nano(timestamp: number): string { return (BigInt(Math.trunc(timestamp)) * 1_000_000n).toString() }
function attributes(values: InsightTelemetryAttributes = {}): object[] {
  return Object.entries(values).map(([key, value]) => ({ key, value: typeof value === 'string' ? { stringValue: value }
    : typeof value === 'boolean' ? { boolValue: value } : { doubleValue: value } }))
}

async function atomicWrite(path: string, text: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try { await handle.writeFile(text); await handle.sync() } finally { await handle.close() }
  await rename(temporary, path)
  // Renaming a synced file does not persist its directory entry across a power failure.
  if (process.platform !== 'win32') {
    const directory = await open(join(path, '..'), 'r')
    try { await directory.sync() } finally { await directory.close() }
  }
}

function parseEntry(text: string): Entry {
  const value: unknown = JSON.parse(text)
  if (!object(value) || value.version !== 1 || typeof value.id !== 'string' || !object(value.input)) throw new Error('Invalid Insight spool record')
  const input = value.input
  if (!Number.isFinite(input.timestamp) || !object(input.attributes ?? {})) throw new Error('Invalid Insight spool observation')
  if (value.resource !== undefined && !resourceSnapshot(value.resource)) throw new Error('Invalid Insight spool resource snapshot')
  if (value.kind === 'log' && typeof input.eventName === 'string'
    && ['product', 'session', 'runtime'].includes(String(input.channel))) {
    const entry = value as LogEntry
    return entry.resource === undefined ? legacyEntry(entry) : entry
  }
  if (value.kind === 'metric' && typeof input.name === 'string' && Number.isFinite(input.value)) {
    const entry = value as MetricEntry
    return entry.resource === undefined ? legacyEntry(entry) : entry
  }
  throw new Error('Invalid Insight spool observation')
}

/**
 * Retains accepted records until an unambiguous OTLP acknowledgement. Intake is synchronous;
 * callers requiring a crash-safe handoff must await whenDurable. Retries can duplicate remote
 * delivery, so collectors must deduplicate log.record.uid (including fragment identities).
 */
export class InsightDelivery implements InsightTelemetrySink {
  /** Deployment-owned interval used by renderer and Main samplers. */
  readonly sampleIntervalMillis: number
  /** Whether retained operational history has a known gap. */
  historyIncomplete = false
  private readonly pending = new Map<string, Pending>()
  private readonly blocked = new Set<string>()
  private readonly acknowledged = new Map<string, number>()
  private readonly canonical = new Map<string, SequenceRange[]>()
  private ackBytes = 0
  private historyBytes = 0
  private readonly failures = new Map<string, unknown>()
  private readonly abort = new AbortController()
  private readonly instance: string
  private bytes = 0
  private writes: Promise<void> = Promise.resolve()
  private exporting: Promise<void> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private closing = false
  private closed = false
  private shutdownTask?: Promise<void>
  private readonly health = new Map<string, HealthCounter>()
  private readonly baseResource: ResourceSnapshot

  private constructor(private readonly options: InsightDeliveryOptions, instance: string) {
    this.instance = instance
    this.sampleIntervalMillis = options.sampleIntervalMillis ?? options.scheduledDelayMillis
    const platform = options.platform ?? process.platform
    this.baseResource = Object.freeze({
      'service.name': options.serviceName, 'service.version': options.serviceVersion,
      'deployment.environment.name': options.environment || process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT || 'unknown',
      'os.type': platform === 'win32' ? 'windows' : platform, 'app.platform': 'desktop',
    })
  }

  /** Create an isolated writer and recover only queues whose writer has stopped.
   * @param options - explicit resource limits, collector configuration and policy.
   * @returns sender ready for synchronous intake.
   */
  static async create(options: InsightDeliveryOptions): Promise<InsightDelivery> {
    for (const name of ['maxQueueSize', 'maxQueueBytes', 'maxExportBatchSize', 'maxRequestBytes', 'scheduledDelayMillis',
      'timeoutMillis', 'shutdownTimeoutMillis', 'retryDelayMillis', 'retentionMillis', 'maxHistoryBytes'] as const) {
      if (!Number.isSafeInteger(options[name]) || options[name] <= 0) throw new TypeError(`Insight ${name} must be a positive integer`)
    }
    if (options.maxContentBytes !== undefined && (!Number.isSafeInteger(options.maxContentBytes) || options.maxContentBytes <= 0)) {
      throw new TypeError('Insight maxContentBytes must be a positive integer')
    }
    for (const endpoint of [options.endpoint, options.metricsEndpoint]) {
      const url = new URL(endpoint)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new TypeError('Insight requires an HTTP(S) collector URL without embedded credentials')
    }
    if (!options.authorization || /[\r\n]/u.test(options.authorization)) throw new TypeError('Insight requires a valid collector authorization header')
    const instance = join(options.directory, 'instances', randomUUID())
    await mkdir(join(instance, 'pending'), { recursive: true, mode: 0o700 })
    await mkdir(join(instance, 'history'), { mode: 0o700 })
    await mkdir(join(instance, 'canonical'), { mode: 0o700 })
    const sender = new InsightDelivery(options, instance)
    await sender.writeOwner(false)
    await sender.recover()
    await sender.pruneHistory()
    if (sender.pending.size) sender.schedule(options.scheduledDelayMillis)
    return sender
  }

  enabled(): boolean { return !this.closing && this.options.enabled() }
  userId(): string | undefined { return this.options.userId }
  isCanonicalAcknowledged(sessionId: string, version: number, seq: number): boolean {
    const key = JSON.stringify([this.options.userId ?? this.options.directory, sessionId, version])
    return (this.canonical.get(key) ?? []).some(([start, end]) => seq >= start && seq <= end)
  }

  /**
   * Admit a redacted log for local persistence and delivery.
   * @param input - captured event and stable identity, when available.
   * @param account - trusted Main account state copied at occurrence; omitted uses the fixed Host account.
   */
  record(input: InsightLogInput, account?: InsightTelemetryAccountContext): void {
    if (!Number.isFinite(input.timestamp)) throw new TypeError('Insight log must contain a finite timestamp')
    const id = input.id ?? brandString<InsightAnalyticsEventId>(randomUUID())
    const context = this.captureContext(account)
    this.enqueue({ version: 1, kind: 'log', id, resource: context.resource,
      input: { ...input, id, body: redactInsightTelemetry(input.body),
        attributes: redactInsightTelemetry(this.identity(input.attributes, context)) as InsightTelemetryAttributes } })
  }

  /**
   * Admit a numeric sample for OTLP Metrics delivery.
   * @param input - instrument sample and scalar dimensions.
   * @param account - trusted Main account state copied at occurrence; omitted uses the fixed Host account.
   */
  metric(input: InsightMetricInput, account?: InsightTelemetryAccountContext): void {
    if (!Number.isFinite(input.value) || !Number.isFinite(input.timestamp)) throw new TypeError('Insight metric must contain finite values')
    const id = input.id ?? brandString<InsightAnalyticsEventId>(randomUUID())
    const context = this.captureContext(account)
    this.enqueue({ version: 1, kind: 'metric', id, resource: context.resource, input: { ...input, id,
      attributes: redactInsightTelemetry(this.identity(input.attributes, context)) as InsightTelemetryAttributes } })
  }

  async whenDurable(id: InsightAnalyticsEventId): Promise<void> {
    if (this.failures.has(id)) throw this.failures.get(id)
    const pending = this.pending.get(id)
    if (pending) return pending.durable
    if (this.acknowledged.has(id)) return
    throw new Error('Insight record was not accepted by this sender')
  }

  /** Attempt current queued exports, stopping at the first unknown outcome.
   * @returns completion of the current attempt; rejected exports remain queued.
   */
  async flush(): Promise<void> {
    if (this.closed) return
    if (this.exporting) return this.exporting
    const operation = this.drain()
    this.exporting = operation
    try { await operation } finally { this.exporting = undefined }
  }

  /** Stop intake, drain to the deadline and retain any unacknowledged records.
   * @returns after disk work and in-flight HTTP requests have settled.
   */
  shutdown(): Promise<void> {
    this.shutdownTask ??= this.close()
    return this.shutdownTask
  }

  /** Read retained redacted product/runtime observations, including exported records.
   * @param query - earliest timestamp and optional Session association.
   * @returns ordered observations deduplicated by stable identity.
   */
  async readRecords(query: { since?: number; sessionId?: string }): Promise<readonly InsightLogInput[]> {
    await this.writes
    const records = new Map<string, InsightLogInput>()
    const minTimestamp = query.since ?? Math.max(0, Date.now() - this.options.retentionMillis)
    if (query.since !== undefined && query.since < Date.now() - this.options.retentionMillis) {
      this.warn('Requested telemetry history exceeds configured retention')
    }
    for (const directory of await this.instances()) {
      for (const file of await this.files(join(directory, 'history'))) {
        if (!file.endsWith('.json')) continue
        try {
          const entry = parseEntry(await readFile(join(directory, 'history', file), 'utf8'))
          if (entry.kind !== 'log' || entry.input.timestamp < minTimestamp) continue
          const sessionId = entry.input.attributes?.['session.id'] ?? entry.input.attributes?.session_id
          if (query.sessionId !== undefined && sessionId !== query.sessionId) continue
          records.set(entry.id, entry.input)
        } catch (error) {
          if (!missing(error)) this.historyGap('Retained telemetry history cannot be read completely')
        }
      }
    }
    return [...records.values()].sort((left, right) => left.timestamp - right.timestamp)
  }

  private captureContext(account?: InsightTelemetryAccountContext): CapturedContext {
    const resource = account === undefined ? this.baseResource
      : { ...this.baseResource, 'deployment.environment.name': account.environment }
    const userId = account === undefined ? this.options.userId : account.userId
    return { resource, attributes: accountAttributes(userId) }
  }

  private contextForEntry(entry: Entry): CapturedContext {
    const resource = entry.resource ?? LEGACY_RESOURCE
    const input = entry.input.attributes ?? {}
    const attributes = Object.fromEntries(Object.entries(input).filter(([key]) => key === 'user_id' || key === 'metadata.incomplete'))
    return { resource, attributes }
  }

  private identity(input: InsightTelemetryAttributes = {}, context: CapturedContext): InsightTelemetryAttributes {
    return { ...stripCommonAttributes(input, false), ...context.attributes }
  }

  private sameContext(left: Entry, right: Entry): boolean {
    const leftResource = left.resource ?? LEGACY_RESOURCE
    const rightResource = right.resource ?? LEGACY_RESOURCE
    for (const key of Object.keys(LEGACY_RESOURCE)) {
      if (leftResource[key] !== rightResource[key]) return false
    }
    const leftAttrs = left.input.attributes ?? {}
    const rightAttrs = right.input.attributes ?? {}
    return leftAttrs.user_id === rightAttrs.user_id && leftAttrs['metadata.incomplete'] === rightAttrs['metadata.incomplete']
  }

  private enqueue(entry: Entry): void {
    if (!this.enabled()) throw new Error('Insight telemetry intake is disabled or closing')
    if (this.pending.has(entry.id)) return
    if (this.isAcknowledged(entry)) { this.remember(entry.id); return }
    const serialized = JSON.stringify(entry)
    const bytes = Buffer.byteLength(serialized)
    if (this.pending.size >= this.options.maxQueueSize || this.bytes + bytes > this.options.maxQueueBytes) {
      this.countHealth('otlp_export_dropped', this.channel(entry), 'queue-full', this.contextForEntry(entry))
      this.warn('Insight telemetry queue is full; capture must retry from its canonical source')
      throw new Error('Insight telemetry queue is full')
    }
    const pending: Pending = { entry, bytes, ready: false, durable: Promise.resolve() }
    this.failures.delete(entry.id)
    this.pending.set(entry.id, pending); this.bytes += bytes
    const write = this.writes.then(async () => {
      await atomicWrite(join(this.instance, 'pending', fileId(entry.id)), serialized)
      pending.ready = true
      if (entry.kind === 'log' && entry.input.channel !== 'session') {
        try {
          await atomicWrite(join(this.instance, 'history', fileId(entry.id)), serialized)
          this.historyBytes += bytes
          if (this.historyBytes > this.options.maxHistoryBytes) await this.pruneHistory()
        } catch (_error) { this.historyGap('Operational telemetry history could not be persisted; export remains queued') }
      }
      this.schedule(this.options.scheduledDelayMillis)
    })
    pending.durable = write
    this.writes = write.catch((error: unknown) => {
      if (!pending.ready) {
        this.pending.delete(entry.id); this.bytes -= bytes; this.failures.set(entry.id, error)
        this.countHealth('otlp_export_failed', this.channel(entry), 'storage', this.contextForEntry(entry))
        if (this.failures.size > this.options.maxQueueSize) {
          const oldest = this.failures.keys().next().value
          if (oldest !== undefined) this.failures.delete(oldest)
        }
        this.warn('Insight telemetry could not reach durable storage; canonical capture must retry')
      }
    })
  }

  private schedule(delay: number): void {
    if (this.closing || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush().catch(() => { this.schedule(this.options.retryDelayMillis) })
    }, delay)
    this.timer.unref()
  }

  private async drain(): Promise<void> {
    await this.writes
    let failed: { error: unknown } | undefined
    let channel: HealthChannel = 'runtime'
    let context = this.captureContext()
    try {
      for (;;) {
        if (!this.pending.size) { channel = 'runtime'; context = this.captureContext(); await this.recover() }
        const first = [...this.pending.values()].find(item => item.ready && !this.blocked.has(item.entry.id))
        if (!first) break
        channel = this.channel(first.entry)
        context = this.contextForEntry(first.entry)
        let batch: { kind: 'log' | 'metric'; items: Pending[]; payloads: string[] }
        try {
          batch = this.nextBatch(first)
          for (const payload of batch.payloads) await this.request(batch.kind, payload)
        } catch (error) {
          if (error instanceof DeliveryFailure && error.reason === 'request-limit') {
            this.blocked.add(first.entry.id)
            this.countHealth('otlp_export_failed', channel, 'request-limit', context)
            this.warn('An Insight record exceeds maxRequestBytes and remains on disk; later records continue')
            continue
          }
          throw error
        }
        for (const item of batch.items) {
          await this.acknowledge(item.entry)
          await rm(join(this.instance, 'pending', fileId(item.entry.id)), { force: true })
          this.pending.delete(item.entry.id); this.bytes -= item.bytes
        }
      }
    } catch (error) {
      this.countHealth('otlp_export_failed', channel, error instanceof DeliveryFailure ? error.reason : 'storage', context)
      this.warn('Insight collector delivery is unacknowledged; durable records are retained for retry')
      failed = { error }
    }
    try { await this.exportHealth() } catch (error) {
      this.warn('Insight delivery health could not be exported; existing counters are retained without counting this failure recursively')
      if (!failed) throw error
    }
    if (failed) throw failed.error
  }

  private nextBatch(first: Pending): { kind: 'log' | 'metric'; items: Pending[]; payloads: string[] } {
    const kind = first.entry.kind
    const resource = first.entry.resource ?? LEGACY_RESOURCE
    const maxContentBytes = this.options.maxContentBytes ?? this.options.maxRequestBytes
    const contentFits = (entry: Entry): boolean => entry.kind !== 'log'
      || Buffer.byteLength(JSON.stringify(entry.input.body === undefined ? null : entry.input.body)) <= maxContentBytes
    const pointOf = (entry: Entry): object => entry.kind === 'log'
      ? this.logPoint(entry, entry.input.body) : this.metricPoint(entry)
    const items: Pending[] = [first]
    const points: object[] = [pointOf(first.entry)]
    let payload = this.envelope(kind, points, resource)
    if (first.entry.kind === 'log' && (!contentFits(first.entry) || Buffer.byteLength(payload) > this.options.maxRequestBytes)) {
      return { kind, items, payloads: this.logRequests(first.entry) }
    }
    for (const candidate of this.pending.values()) {
      if (candidate === first || !candidate.ready || this.blocked.has(candidate.entry.id)) continue
      if (items.length >= this.options.maxExportBatchSize || candidate.entry.kind !== kind
        || !this.sameContext(first.entry, candidate.entry) || !contentFits(candidate.entry)) break
      const point = pointOf(candidate.entry)
      const nextPayload = this.envelope(kind, [...points, point], resource)
      if (Buffer.byteLength(nextPayload) > this.options.maxRequestBytes) break
      items.push(candidate); points.push(point); payload = nextPayload
    }
    return { kind, items, payloads: [payload] }
  }

  private channel(entry: Entry): HealthChannel { return entry.kind === 'log' ? entry.input.channel : 'metrics' }

  private countHealth(name: HealthCounter['name'], channel: HealthChannel, reason: FailureReason,
    context: CapturedContext = this.captureContext()): void {
    const key = JSON.stringify([name, channel, reason, context])
    const counter = this.health.get(key)
    if (counter) counter.value++
    else this.health.set(key, { name, channel, reason, value: 1, context })
    if (!this.exporting) this.schedule(this.options.scheduledDelayMillis)
  }

  private async exportHealth(): Promise<void> {
    const snapshot = [...this.health].map(([key, counter]) => ({ key, ...counter }))
    for (const counter of snapshot) {
      const payload = this.envelope('metric', [this.metricPoint({ version: 1, kind: 'metric', id: randomUUID(), input: {
        name: counter.name, value: counter.value, timestamp: Date.now(), attributes: {
          ...counter.context.attributes,
          signal: counter.channel === 'metrics' ? 'metrics' : 'logs', channel: counter.channel, reason: counter.reason,
        },
      } })], counter.context.resource)
      await this.request('metric', payload)
      const current = this.health.get(counter.key)
      if (current) {
        current.value -= counter.value
        if (!current.value) this.health.delete(counter.key)
      }
    }
  }

  private envelope(kind: 'log' | 'metric', values: readonly object[], snapshot: ResourceSnapshot): string {
    const resource = { attributes: attributes(snapshot) }
    const scope = { name: '@insight-ai/product-analytics' }
    return JSON.stringify(kind === 'log' ? { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: values }] }] }
      : { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics: values }] }] })
  }

  private logPoint(entry: LogEntry, body: unknown, extra: InsightTelemetryAttributes = {}): object {
    return { timeUnixNano: nano(entry.input.timestamp), observedTimeUnixNano: nano(entry.input.timestamp), eventName: entry.input.eventName,
      ...(body === undefined ? {} : { body: { stringValue: JSON.stringify(body) } }),
      attributes: attributes(recordAttributes({ ...entry.input.attributes,
        'insight.channel': entry.input.channel, 'log.record.uid': entry.id, ...extra })) }
  }

  private logRequests(entry: LogEntry): string[] {
    const bytes = Buffer.from(entry.input.body === undefined ? '' : JSON.stringify(entry.input.body))
    const resource = entry.resource ?? LEGACY_RESOURCE
    const complete = this.envelope('log', [this.logPoint(entry, entry.input.body)], resource)
    const maxContentBytes = this.options.maxContentBytes ?? this.options.maxRequestBytes
    if (Buffer.byteLength(complete) <= this.options.maxRequestBytes && bytes.length <= maxContentBytes) return [complete]
    const digest = createHash('sha256').update(bytes).digest('hex')
    const point = (fragment: Buffer, index: number, count: number, plan: string, offset: number) => this.logPoint(entry, fragment.toString('base64'), {
      'log.record.uid': `${entry.id}:${plan}:${index}`, 'insight.fragment.id': entry.id, 'insight.fragment.index': index,
      'insight.fragment.plan': plan, 'insight.fragment.offset': offset, 'insight.fragment.length': fragment.length,
      'insight.fragment.count': count, 'insight.fragment.encoding': 'base64-json-utf8', 'insight.fragment.sha256': digest,
    })
    let low = 1; let high = Math.min(bytes.length, maxContentBytes); let size = 0
    while (low <= high) {
      const middle = Math.floor((low + high) / 2)
      const probe = this.envelope('log', [point(bytes.subarray(0, middle), bytes.length, bytes.length, '0'.repeat(64), bytes.length)], resource)
      if (Buffer.byteLength(probe) <= this.options.maxRequestBytes) { size = middle; low = middle + 1 } else high = middle - 1
    }
    if (!size) throw new DeliveryFailure('request-limit', 'Insight maxRequestBytes cannot hold the OTLP fragment envelope')
    const count = Math.ceil(bytes.length / size)
    const plan = createHash('sha256').update(`${digest}:${size}`).digest('hex')
    return Array.from({ length: count }, (_, index) => this.envelope('log', [point(
      bytes.subarray(index * size, (index + 1) * size), index, count, plan, index * size,
    )], resource))
  }

  private metricPoint(entry: MetricEntry): object {
    const input = entry.input
    const dimensions = attributes(recordAttributes(input.attributes))
    const point = { timeUnixNano: nano(input.timestamp), attributes: dimensions }
    if (input.name.endsWith('_ms')) return { name: input.name, unit: 'ms', histogram: { aggregationTemporality: 1,
      dataPoints: [{ ...point, startTimeUnixNano: nano(input.timestamp), count: '1', sum: input.value,
        bucketCounts: ['1'], explicitBounds: [], min: input.value, max: input.value }] } }
    if (input.name === 'main_process_rss_bytes' || input.name === 'render_fps_p50') return { name: input.name,
      unit: input.name === 'main_process_rss_bytes' ? 'By' : '1', gauge: { dataPoints: [{ ...point, asDouble: input.value }] } }
    return { name: input.name, unit: '1', sum: { aggregationTemporality: 1, isMonotonic: true,
      dataPoints: [{ ...point, startTimeUnixNano: nano(input.timestamp), asDouble: input.value }] } }
  }

  private async request(kind: 'log' | 'metric', body: string): Promise<void> {
    if (Buffer.byteLength(body) > this.options.maxRequestBytes) throw new DeliveryFailure('request-limit', 'Insight OTLP request exceeds the configured byte limit')
    const timeout = AbortSignal.timeout(this.options.timeoutMillis)
    let response: Response
    try {
      response = await fetch(kind === 'log' ? this.options.endpoint : this.options.metricsEndpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: this.options.authorization }, body,
        redirect: 'error', signal: AbortSignal.any([this.abort.signal, timeout]),
      })
    } catch (error) { throw this.transportFailure(error, timeout) }
    if (!response.ok) {
      try { await response.body?.cancel() } catch (_error) { /* The HTTP rejection already establishes an unknown delivery outcome. */ }
      throw new DeliveryFailure('http', `Insight collector HTTP ${response.status}`)
    }
    const reader = response.body?.getReader()
    let text = ''; let bytes = 0
    if (reader) {
      const decoder = new TextDecoder()
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          bytes += chunk.value.byteLength
          if (bytes > this.options.maxRequestBytes) {
            try { await reader.cancel() } catch (_error) { /* Response size already establishes an invalid acknowledgement. */ }
            throw new DeliveryFailure('invalid-response', 'Insight collector response exceeds byte limit')
          }
          text += decoder.decode(chunk.value, { stream: true })
        }
        text += decoder.decode()
      } catch (error) {
        throw error instanceof DeliveryFailure ? error : this.transportFailure(error, timeout)
      } finally { reader.releaseLock() }
    }
    let result: unknown = {}
    if (text.trim()) {
      try { result = JSON.parse(text) } catch (_error) {
        throw new DeliveryFailure('invalid-response', 'Insight collector returned invalid JSON')
      }
    }
    if (!object(result)) throw new DeliveryFailure('invalid-response', 'Insight collector returned an invalid OTLP response')
    if (result.partialSuccess !== undefined) {
      if (!object(result.partialSuccess)) throw new DeliveryFailure('invalid-response', 'Insight collector returned invalid partial success')
      const partial = result.partialSuccess
      const rejected = kind === 'log' ? partial.rejectedLogRecords : partial.rejectedDataPoints
      if ((rejected !== undefined && rejected !== '0' && rejected !== 0) || (typeof partial.errorMessage === 'string' && partial.errorMessage.length)) {
        throw new DeliveryFailure('partial', 'Insight collector reported partial success; record identities are retained for retry')
      }
    }
  }

  private transportFailure(cause: unknown, timeout: AbortSignal): DeliveryFailure {
    const reason = this.abort.signal.aborted ? 'shutdown' : timeout.aborted ? 'timeout' : 'network'
    return new DeliveryFailure(reason, 'Insight collector transport did not return an acknowledgement', { cause })
  }

  private async recover(): Promise<void> {
    const directories = await this.instances()
    for (const directory of directories) {
      try {
        await stat(join(directory, 'history-incomplete.json'))
        this.historyIncomplete = true
      } catch (error) { if (!missing(error)) this.historyGap('Operational history completeness cannot be checked') }
      for (const file of await this.files(join(directory, 'canonical'))) {
        if (!file.endsWith('.json')) continue
        const value: unknown = JSON.parse(await readFile(join(directory, 'canonical', file), 'utf8'))
        if (!object(value) || typeof value.key !== 'string' || !Array.isArray(value.ranges)) throw new Error('Invalid Insight canonical acknowledgement index')
        for (const range of value.ranges) {
          if (!Array.isArray(range) || range.length !== 2 || typeof range[0] !== 'number' || typeof range[1] !== 'number'
            || !Number.isSafeInteger(range[0]) || !Number.isSafeInteger(range[1]) || range[0] > range[1]) throw new Error('Invalid Insight canonical acknowledgement range')
          this.addRange(value.key, range[0], range[1])
        }
      }
      try {
        const text = await readFile(join(directory, 'ack.jsonl'), 'utf8')
        for (const line of text.split('\n').filter(Boolean)) {
          try {
            const value: unknown = JSON.parse(line)
            if (object(value) && typeof value.id === 'string' && typeof value.time === 'number'
              && value.time >= Date.now() - this.options.retentionMillis) this.remember(value.id, value.time)
          }
          catch (_error) { this.warn('Insight acknowledgement index has an incomplete entry; pending records will retry') }
        }
      } catch (error) { if (!missing(error)) throw error }
    }
    for (const directory of directories) {
      if (directory === this.instance || await this.live(directory)) continue
      for (const file of await this.files(join(directory, 'pending'))) {
        if (!file.endsWith('.json')) continue
        try {
          const path = join(directory, 'pending', file)
          const fileBytes = (await stat(path)).size
          if (fileBytes > this.options.maxQueueBytes) {
            this.warn('An older Insight record exceeds the queue byte budget and remains on disk; increase maxQueueBytes to recover it')
            this.countHealth('otlp_export_failed', 'runtime', 'request-limit', {
              resource: LEGACY_RESOURCE, attributes: { 'metadata.incomplete': true },
            })
            continue
          }
          if (this.pending.size >= this.options.maxQueueSize || this.bytes + fileBytes > this.options.maxQueueBytes) continue
          const serialized = await readFile(path, 'utf8')
          const entry = parseEntry(serialized)
          if (this.isAcknowledged(entry)) { await rm(path, { force: true }); continue }
          if (this.pending.has(entry.id)) continue
          const bytes = Buffer.byteLength(serialized)
          if (this.pending.size >= this.options.maxQueueSize || this.bytes + bytes > this.options.maxQueueBytes) continue
          await rename(path, join(this.instance, 'pending', fileId(entry.id)))
          if (entry.kind === 'log' && entry.input.channel !== 'session') {
            try { await atomicWrite(join(this.instance, 'history', fileId(entry.id)), serialized) }
            catch (_error) { this.historyGap('Recovered operational history could not be retained') }
          }
          this.pending.set(entry.id, { entry, bytes, ready: true, durable: Promise.resolve() }); this.bytes += bytes
        } catch (error) { if (!missing(error)) this.warn('An Insight spool record cannot be recovered and remains on disk') }
      }
    }
  }

  private source(entry: Entry): CanonicalAck | undefined {
    if (entry.kind !== 'log' || entry.input.channel !== 'session') return undefined
    const attrs = entry.input.attributes
    const session = attrs?.['session.id']; const version = attrs?.['session.format_version']; const seq = attrs?.['event.seq']
    if (typeof session !== 'string' || typeof version !== 'number' || typeof seq !== 'number' || !Number.isSafeInteger(seq)) return undefined
    return { key: JSON.stringify([attrs?.user_id ?? this.options.directory, session, version]), seq }
  }

  private isAcknowledged(entry: Entry): boolean {
    if (this.acknowledged.has(entry.id)) return true
    const source = this.source(entry)
    return source !== undefined && (this.canonical.get(source.key) ?? []).some(([start, end]) => source.seq >= start && source.seq <= end)
  }

  private remember(id: string, time = Date.now()): void {
    if (!this.acknowledged.has(id)) this.ackBytes += Buffer.byteLength(id) + 32
    this.acknowledged.set(id, time)
    const cutoff = Date.now() - this.options.retentionMillis
    for (const [key, timestamp] of this.acknowledged) {
      if (timestamp >= cutoff && this.ackBytes <= this.options.maxHistoryBytes) continue
      this.acknowledged.delete(key); this.ackBytes -= Buffer.byteLength(key) + 32
    }
  }

  private addRange(key: string, start: number, end: number): void {
    this.canonical.set(key, this.mergedRanges(this.canonical.get(key) ?? [], start, end))
  }

  private mergedRanges(existing: readonly SequenceRange[], start: number, end: number): SequenceRange[] {
    const ordered: SequenceRange[] = [...existing.map(([first, last]): SequenceRange => [first, last]), [start, end]]
    ordered.sort((left, right) => left[0] - right[0])
    const merged: SequenceRange[] = []
    for (const range of ordered) {
      const previous = merged.at(-1)
      if (previous && range[0] <= previous[1] + 1) previous[1] = Math.max(previous[1], range[1])
      else merged.push(range)
    }
    return merged
  }

  private async acknowledge(entry: Entry): Promise<void> {
    const source = this.source(entry)
    if (source) {
      const ranges = this.mergedRanges(this.canonical.get(source.key) ?? [], source.seq, source.seq)
      await atomicWrite(join(this.instance, 'canonical', fileId(source.key)), JSON.stringify({ key: source.key, ranges }))
      this.canonical.set(source.key, ranges)
    } else {
      const path = join(this.instance, 'ack.jsonl')
      const handle = await open(path, 'a', 0o600)
      try { await handle.writeFile(`${JSON.stringify({ id: entry.id, time: Date.now() })}\n`); await handle.sync() } finally { await handle.close() }
      this.remember(entry.id)
      if ((await stat(path)).size > this.options.maxHistoryBytes) {
        await atomicWrite(path, [...this.acknowledged].map(([id, time]) => JSON.stringify({ id, time })).join('\n') + '\n')
      }
    }
    this.remember(entry.id)
  }

  private async live(directory: string): Promise<boolean> {
    try {
      const owner: unknown = JSON.parse(await readFile(join(directory, 'owner.json'), 'utf8'))
      if (!object(owner) || typeof owner.pid !== 'number') return true
      if (owner.closed === true) return false
      if (owner.pid === process.pid) return owner.started === performance.timeOrigin
      try { process.kill(owner.pid, 0); return true } catch (error) {
        return !(object(error) && error.code === 'ESRCH')
      }
    } catch (_error) { this.warn('Insight spool ownership is unreadable; its queue was left untouched'); return true }
  }

  private async instances(): Promise<string[]> {
    return (await this.files(join(this.options.directory, 'instances'))).map(name => join(this.options.directory, 'instances', name))
  }
  private async files(directory: string): Promise<string[]> {
    try { return await readdir(directory) } catch (error) { if (missing(error)) return []; throw error }
  }
  private writeOwner(closed: boolean): Promise<void> {
    return atomicWrite(join(this.instance, 'owner.json'), JSON.stringify({ pid: process.pid, started: performance.timeOrigin, closed }))
  }

  private async pruneHistory(): Promise<void> {
    const records: { path: string; size: number; timestamp: number }[] = []
    const cutoff = Date.now() - this.options.retentionMillis
    for (const directory of await this.instances()) {
      for (const file of await this.files(join(directory, 'history'))) {
        if (!file.endsWith('.json')) continue
        const path = join(directory, 'history', file)
        try {
          const entry = parseEntry(await readFile(path, 'utf8'))
          if (entry.input.timestamp < cutoff) { await rm(path, { force: true }); continue }
          records.push({ path, size: (await stat(path)).size, timestamp: entry.input.timestamp })
        } catch (error) { if (!missing(error)) this.historyGap('Operational telemetry history retention could not be checked') }
      }
    }
    records.sort((left, right) => left.timestamp - right.timestamp)
    let bytes = records.reduce((total, record) => total + record.size, 0)
    for (const record of records) {
      if (bytes <= this.options.maxHistoryBytes) break
      await rm(record.path, { force: true }); bytes -= record.size
      this.historyGap('Operational telemetry history exceeded its byte budget; oldest observations were evicted')
    }
    this.historyBytes = bytes
    if (this.historyIncomplete) await atomicWrite(join(this.instance, 'history-incomplete.json'), '{"incomplete":true}')
  }

  private historyGap(message: string): void {
    this.historyIncomplete = true; this.warn(message)
  }
  private warn(message: string): void {
    try { this.options.onWarning(message) } catch (_error) { process.emitWarning(message) }
  }

  private async close(): Promise<void> {
    this.closing = true
    if (this.timer) clearTimeout(this.timer)
    const deadline = setTimeout(() =>{  this.abort.abort(new Error('Insight shutdown deadline reached')) }, this.options.shutdownTimeoutMillis)
    deadline.unref()
    try {
      await this.writes
      try { await this.flush() } catch (_error) {
        // Durable records remain pending when delivery cannot finish before shutdown.
      }
      if (this.failures.size) throw new AggregateError([...this.failures.values()], 'Insight telemetry could not be persisted before shutdown')
    } finally {
      clearTimeout(deadline); this.abort.abort(); this.closed = true
      if (this.historyIncomplete) await atomicWrite(join(this.instance, 'history-incomplete.json'), '{"incomplete":true}')
      await this.writeOwner(true)
    }
  }
}
