/** Bounded in-memory OTLP delivery with finite retries. */
import { createHash, randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { InsightAnalyticsEventId } from './types.ts'
import type {
  InsightLogInput, InsightMetricInput, InsightTelemetryAccountContext, InsightTelemetryAttributes, InsightTelemetrySink,
} from './telemetry-types.ts'
import { redactInsightTelemetry } from './redaction.ts'

/** Validated deployment choices for the in-memory sender. */
export interface InsightDeliveryOptions {
  readonly endpoint: string
  readonly metricsEndpoint: string
  readonly authorization: string
  readonly serviceVersion: string
  readonly serviceName: string
  readonly environment?: string
  readonly platform?: string
  readonly maxQueueSize: number
  readonly maxExportAttempts: number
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
  /** Optional process-local policy checked before admission and every export. */
  readonly policy?: InsightDeliveryPolicy
  readonly onWarning: (message: string) => void
  readonly sampleIntervalMillis?: number
}

/** Process-local admission and export policy owned by the sender. */
export interface InsightDeliveryPolicy {
  /** @param account - trusted account supplied with the observation. @returns whether to admit it. */
  accept(account: InsightTelemetryAccountContext | undefined): boolean
  /** @returns whether queued observations may be exported. */
  canSend(): boolean
  /** Release policy resources after sender shutdown. */
  dispose(): void
}

type ResourceSnapshot = Readonly<Record<string, string>>
interface CapturedContext { readonly resource: ResourceSnapshot; readonly attributes: InsightTelemetryAttributes }
type LogEntry = { version: 1; kind: 'log'; id: string; input: InsightLogInput; resource: ResourceSnapshot }
type MetricEntry = { version: 1; kind: 'metric'; id: string; input: InsightMetricInput; resource: ResourceSnapshot }
type Entry = LogEntry | MetricEntry
interface Pending { entry: Entry; bytes: number; attempts: number }
type JsonObject = Record<string, unknown>
type FailureReason = 'http' | 'network' | 'timeout' | 'shutdown'
  | 'partial' | 'invalid-response' | 'request-limit'

const COMMON_ATTRIBUTES = new Set([
  'user_id', 'environment', 'app_version', 'platform', 'client_type', 'service.name', 'service.version',
  'deployment.environment.name', 'deployment.environment', 'os.type', 'app.platform', 'metadata.incomplete',
  'user.id', 'enduser.id', 'service.environment', 'os.platform', 'app.version',
])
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

class DeliveryFailure extends Error {
  constructor(readonly reason: FailureReason, message: string, options?: ErrorOptions) { super(message, options) }
}

function object(value: unknown): value is JsonObject { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function nano(timestamp: number): string { return (BigInt(Math.trunc(timestamp)) * 1_000_000n).toString() }
function attributes(values: InsightTelemetryAttributes = {}): object[] {
  return Object.entries(values).map(([key, value]) => ({ key, value: typeof value === 'string' ? { stringValue: value }
    : typeof value === 'boolean' ? { boolValue: value } : { doubleValue: value } }))
}

/** Bounded best-effort sender. Network retries may duplicate records at the collector. */
export class InsightDelivery implements InsightTelemetrySink {
  /** Deployment-owned interval used by renderer and Main samplers. */
  readonly sampleIntervalMillis: number
  /** Whether retained operational history has a known gap. */
  historyIncomplete = false
  private readonly pending: Pending[] = []
  private readonly history: { input: InsightLogInput; bytes: number }[] = []
  private abort = new AbortController()
  private generation = 0
  private bytes = 0
  private historyBytes = 0
  private exporting: Promise<void> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private closing = false
  private closed = false
  private shutdownTask?: Promise<void>
  private readonly baseResource: ResourceSnapshot

  private constructor(private readonly options: InsightDeliveryOptions) {
    this.sampleIntervalMillis = options.sampleIntervalMillis ?? options.scheduledDelayMillis
    const platform = options.platform ?? process.platform
    this.baseResource = Object.freeze({
      'service.name': options.serviceName, 'service.version': options.serviceVersion,
      'deployment.environment.name': options.environment || process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT || 'unknown',
      'os.type': platform === 'win32' ? 'windows' : platform, 'app.platform': 'desktop',
    })
  }

  /**
   * Validate collector settings before accepting observations.
   * @param options - Collector endpoints, credentials and delivery limits.
   * @returns A bounded in-memory sender owned by the caller.
   */
  static create(options: InsightDeliveryOptions): Promise<InsightDelivery> {
    for (const name of ['maxQueueSize', 'maxQueueBytes', 'maxExportAttempts', 'maxExportBatchSize', 'maxRequestBytes', 'scheduledDelayMillis',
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
    return Promise.resolve(new InsightDelivery(options))
  }

  enabled(): boolean { return !this.closing && this.options.enabled() }
  userId(): string | undefined { return this.options.userId }

  /**
   * Admit a redacted log for best-effort delivery.
   * @param input - captured event and stable identity, when available.
   * @param account - trusted Main account state copied at occurrence; omitted uses the fixed Host account.
   */
  record(input: InsightLogInput, account?: InsightTelemetryAccountContext): void {
    if (this.closing || this.options.policy?.accept(account) === false || !this.enabled()) return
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
    if (this.closing || this.options.policy?.accept(account) === false || !this.enabled()) return
    if (!Number.isFinite(input.value) || !Number.isFinite(input.timestamp)) throw new TypeError('Insight metric must contain finite values')
    const id = input.id ?? brandString<InsightAnalyticsEventId>(randomUUID())
    const context = this.captureContext(account)
    this.enqueue({ version: 1, kind: 'metric', id, resource: context.resource, input: { ...input, id,
      attributes: redactInsightTelemetry(this.identity(input.attributes, context)) as InsightTelemetryAttributes } })
  }

  /** Attempt queued exports once. @returns when this attempt finishes. */
  async flush(): Promise<void> {
    if (this.closed) return
    if (!this.canSend()) return
    if (this.exporting) return this.exporting
    this.clearTimer()
    const generation = this.generation
    const operation = this.drain(generation, this.abort.signal)
    this.exporting = operation
    try { await operation } finally {
      if (this.exporting === operation) {
        this.exporting = undefined
        if (!this.closing && this.pending.length) {
          this.clearTimer()
          this.schedule(this.options.retryDelayMillis)
        }
      }
    }
  }

  /** Discard queued observations and cancel the current export without closing the sender. */
  revoke(): void {
    this.generation++
    this.clearTimer()
    this.pending.length = 0
    this.bytes = 0
    this.abort.abort()
    this.abort = new AbortController()
    this.exporting = undefined
  }

  /** Stop intake and make a bounded final export attempt. @returns when shutdown finishes. */
  shutdown(): Promise<void> {
    this.shutdownTask ??= this.close()
    return this.shutdownTask
  }

  /**
   * Read operational records still retained in memory.
   * @param query - Optional inclusive start time in milliseconds and Session identifier.
   * @returns Matching records in ascending timestamp order.
   */
  readRecords(query: { since?: number; sessionId?: string }): Promise<readonly InsightLogInput[]> {
    this.pruneHistory()
    const cutoff = query.since ?? Math.max(0, Date.now() - this.options.retentionMillis)
    return Promise.resolve(this.history.map(item => item.input).filter(input => input.timestamp >= cutoff
      && (query.sessionId === undefined || (input.attributes?.['session.id'] ?? input.attributes?.session_id) === query.sessionId))
      .sort((left, right) => left.timestamp - right.timestamp))
  }

  private captureContext(account?: InsightTelemetryAccountContext): CapturedContext {
    const resource = account === undefined ? this.baseResource
      : { ...this.baseResource, 'deployment.environment.name': account.environment }
    const userId = account === undefined ? this.options.userId : account.userId
    return { resource, attributes: accountAttributes(userId) }
  }

  private identity(input: InsightTelemetryAttributes = {}, context: CapturedContext): InsightTelemetryAttributes {
    return { ...stripCommonAttributes(input, false), ...context.attributes }
  }

  private sameContext(left: Entry, right: Entry): boolean {
    const leftResource = left.resource
    const rightResource = right.resource
    for (const key of Object.keys(this.baseResource)) {
      if (leftResource[key] !== rightResource[key]) return false
    }
    const leftAttrs = left.input.attributes ?? {}
    const rightAttrs = right.input.attributes ?? {}
    return leftAttrs.user_id === rightAttrs.user_id && leftAttrs['metadata.incomplete'] === rightAttrs['metadata.incomplete']
  }

  private enqueue(entry: Entry): void {
    if (!this.enabled()) return
    const bytes = Buffer.byteLength(JSON.stringify(entry))
    if (entry.kind === 'log' && entry.input.channel !== 'session') {
      this.history.push({ input: entry.input, bytes }); this.historyBytes += bytes
      this.pruneHistory()
    }
    if (this.pending.length >= this.options.maxQueueSize || this.bytes + bytes > this.options.maxQueueBytes) {
      return
    }
    this.pending.push({ entry, bytes, attempts: 0 }); this.bytes += bytes
    this.schedule(this.options.scheduledDelayMillis)
  }

  private pruneHistory(): void {
    const cutoff = Date.now() - this.options.retentionMillis
    let retained = 0
    for (const item of this.history) {
      if (item.input.timestamp < cutoff || this.historyBytes > this.options.maxHistoryBytes) {
        this.historyBytes -= item.bytes; this.historyIncomplete = true
      } else this.history[retained++] = item
    }
    this.history.length = retained
  }

  private schedule(delay: number): void {
    if (this.closing || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush().catch(() => { this.warn('Insight telemetry export failed') })
    }, delay)
    this.timer.unref()
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }

  private remove(items: readonly Pending[]): void {
    for (const item of items) {
      const index = this.pending.indexOf(item)
      if (index !== -1) { this.pending.splice(index, 1); this.bytes -= item.bytes }
    }
  }

  private async drain(generation: number, signal: AbortSignal): Promise<void> {
    while (this.pending.length && !this.stopped(generation)) {
      const first = this.pending[0]
      if (!first) break
      let items: Pending[] = [first]
      try {
        const batch = this.nextBatch(first)
        items = batch.items
        for (const payload of batch.payloads) {
          if (this.stopped(generation) || !this.canSend() || this.stopped(generation)) return
          await this.request(batch.kind, payload, signal)
        }
        if (this.stopped(generation)) return
        this.remove(items)
      } catch (error) {
        if (this.stopped(generation)) return
        const reason = error instanceof DeliveryFailure ? error.reason : 'network'
        this.warn('Insight telemetry export failed')
        for (const item of items) {
          item.attempts++
          if (reason === 'request-limit' || item.attempts >= this.options.maxExportAttempts) {
            this.remove([item])
          }
        }
        if (reason !== 'request-limit' && items.some(item => this.pending.includes(item))) break
      }
    }
  }

  private nextBatch(first: Pending): { kind: 'log' | 'metric'; items: Pending[]; payloads: Iterable<string> } {
    const kind = first.entry.kind
    const resource = first.entry.resource
    const maxContentBytes = this.options.maxContentBytes ?? this.options.maxRequestBytes
    const fits = (entry: Entry): boolean => entry.kind !== 'log'
      || Buffer.byteLength(JSON.stringify(entry.input.body === undefined ? null : entry.input.body)) <= maxContentBytes
    const point = (entry: Entry): object => entry.kind === 'log' ? this.logPoint(entry, entry.input.body) : this.metricPoint(entry)
    const items: Pending[] = [first]
    const points: object[] = [point(first.entry)]
    let payload = this.envelope(kind, points, resource)
    if (first.entry.kind === 'log' && (!fits(first.entry) || Buffer.byteLength(payload) > this.options.maxRequestBytes)) {
      return { kind, items, payloads: this.logRequests(first.entry) }
    }
    for (const candidate of this.pending.slice(1)) {
      if (items.length >= this.options.maxExportBatchSize || candidate.entry.kind !== kind
        || !this.sameContext(first.entry, candidate.entry) || !fits(candidate.entry)) break
      const next = point(candidate.entry)
      const nextPayload = this.envelope(kind, [...points, next], resource)
      if (Buffer.byteLength(nextPayload) > this.options.maxRequestBytes) break
      items.push(candidate); points.push(next); payload = nextPayload
    }
    return { kind, items, payloads: [payload] }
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

  private *logRequests(entry: LogEntry): Iterable<string> {
    const bytes = Buffer.from(entry.input.body === undefined ? '' : JSON.stringify(entry.input.body))
    const resource = entry.resource
    const complete = this.envelope('log', [this.logPoint(entry, entry.input.body)], resource)
    const maxContentBytes = this.options.maxContentBytes ?? this.options.maxRequestBytes
    if (Buffer.byteLength(complete) <= this.options.maxRequestBytes && bytes.length <= maxContentBytes) { yield complete; return }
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
    for (let index = 0; index < count; index++) yield this.envelope('log', [point(
      bytes.subarray(index * size, (index + 1) * size), index, count, plan, index * size,
    )], resource)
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

  private async request(kind: 'log' | 'metric', body: string, signal: AbortSignal): Promise<void> {
    if (Buffer.byteLength(body) > this.options.maxRequestBytes) throw new DeliveryFailure('request-limit', 'Insight OTLP request exceeds the configured byte limit')
    const timeout = AbortSignal.timeout(this.options.timeoutMillis)
    let response: Response
    try {
      response = await fetch(kind === 'log' ? this.options.endpoint : this.options.metricsEndpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: this.options.authorization }, body,
        redirect: 'error', signal: AbortSignal.any([signal, timeout]),
      })
    } catch (error) { throw this.transportFailure(error, timeout, signal) }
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
        throw error instanceof DeliveryFailure ? error : this.transportFailure(error, timeout, signal)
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

  private transportFailure(cause: unknown, timeout: AbortSignal, signal: AbortSignal): DeliveryFailure {
    const reason = signal.aborted ? 'shutdown' : timeout.aborted ? 'timeout' : 'network'
    return new DeliveryFailure(reason, 'Insight collector transport did not return an acknowledgement', { cause })
  }

  private stopped(generation: number): boolean { return this.closed || this.generation !== generation }

  private canSend(): boolean {
    if (this.options.policy?.canSend() !== false) return true
    this.revoke()
    return false
  }

  private warn(message: string): void {
    try { this.options.onWarning(message) } catch (_error) { process.emitWarning(message) }
  }

  private async close(): Promise<void> {
    this.closing = true
    this.clearTimer()
    let deadline: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>((resolve) => {
      deadline = setTimeout(() => { this.abort.abort(); resolve() }, this.options.shutdownTimeoutMillis)
      deadline.unref()
    })
    try { await Promise.race([this.flush().catch(() => undefined), timeout]) } finally {
      if (deadline) clearTimeout(deadline)
      this.closed = true; this.abort.abort()
      this.pending.length = 0; this.bytes = 0
      this.history.length = 0; this.historyBytes = 0
      this.options.policy?.dispose()
    }
  }
}
