import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { InsightDelivery, type InsightDeliveryOptions } from '../src/delivery.ts'
import type { InsightAnalyticsEventId } from '../src/types.ts'
import { createInsightDesktopTelemetry, insightMetricsEndpoint } from '../src/desktop-telemetry.ts'

const directories: string[] = []
const senders: InsightDelivery[] = []
afterEach(async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  for (const sender of senders.splice(0)) await sender.shutdown()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
  vi.unstubAllGlobals(); vi.unstubAllEnvs()
})
async function setup(overrides: Partial<InsightDeliveryOptions> = {}) {
  const options: InsightDeliveryOptions = { endpoint: 'https://collector.example/v1/logs',
    metricsEndpoint: 'https://collector.example/v1/metrics', authorization: 'Bearer collector-secret',
    serviceVersion: '1.0', serviceName: 'test', maxQueueSize: 20, maxQueueBytes: 1000000, maxExportAttempts: 3, maxExportBatchSize: 20,
    maxRequestBytes: 2000, scheduledDelayMillis: 100000, timeoutMillis: 1000, shutdownTimeoutMillis: 100,
    retryDelayMillis: 100000, retentionMillis: 86400000, maxHistoryBytes: 1000000,
    enabled: () => true, onWarning: vi.fn(), ...overrides }
  const sender = await InsightDelivery.create(options); senders.push(sender)
  return { sender, options }
}
const id = (value: string) => brandString<InsightAnalyticsEventId>(value)
function requestBody(init: RequestInit): string {
  if (typeof init.body !== 'string') throw new TypeError('Expected a JSON request body')
  return init.body
}
interface TestLog { body: { stringValue: string }; attributes: { key: string; value: { stringValue: string } }[] }
interface TestLogs { resourceLogs: { scopeLogs: { logRecords: TestLog[] }[] }[] }
interface TestMetric {
  histogram: { dataPoints: { sum: number }[] }
  gauge: { dataPoints: { asDouble: number }[] }
  sum: { aggregationTemporality: number }
}
interface TestMetrics { resourceMetrics: { scopeMetrics: { metrics: TestMetric[] }[] }[] }
type TestAttributes = { key: string; value: { stringValue?: string; boolValue?: boolean; doubleValue?: number } }[]
interface TestObservationEnvelope {
  resourceLogs?: { resource: { attributes: TestAttributes }; scopeLogs: { logRecords: { attributes: TestAttributes }[] }[] }[]
  resourceMetrics?: {
    resource: { attributes: TestAttributes }
    scopeMetrics: { metrics: {
      name: string
      sum?: { dataPoints: { attributes: TestAttributes }[] }
      gauge?: { dataPoints: { attributes: TestAttributes }[] }
      histogram?: { dataPoints: { attributes: TestAttributes }[] }
    }[] }[]
  }[]
}
function scalarAttributes(values: TestAttributes) {
  return Object.fromEntries(values.map(({ key, value }) => [key, value.stringValue ?? value.boolValue ?? value.doubleValue]))
}
function observations(bodies: readonly string[]) {
  return bodies.flatMap((body) => {
    const envelope = JSON.parse(body) as TestObservationEnvelope
    return [
      ...(envelope.resourceLogs ?? []).flatMap(group => group.scopeLogs.flatMap(scope => scope.logRecords.map(point => ({
        name: 'log', resource: scalarAttributes(group.resource.attributes), attributes: scalarAttributes(point.attributes),
      })))),
      ...(envelope.resourceMetrics ?? []).flatMap(group => group.scopeMetrics.flatMap(scope => scope.metrics.flatMap(metric =>
        (metric.sum ?? metric.gauge ?? metric.histogram)!.dataPoints.map(point => ({
          name: metric.name, resource: scalarAttributes(group.resource.attributes), attributes: scalarAttributes(point.attributes),
        }))))),
    ]
  })
}
it.each([undefined, '', 'test', 'production'])('exports the existing service environment %s on Logs and Metrics', async (environment) => {
  vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', environment)
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { calls.push(requestBody(init)); return new Response('{}') }))
  const { sender } = await setup()
  sender.record({ eventName: 'model_switch', channel: 'product', timestamp: Date.now(), body: 'model_switch' })
  sender.metric({ name: 'session_load_ms', value: 42, timestamp: Date.now() })
  await sender.flush()
  expect(calls).toHaveLength(2)
  for (const body of calls) {
    const envelope = JSON.parse(body) as {
      resourceLogs?: { resource: { attributes: { key: string; value: { stringValue: string } }[] } }[]
      resourceMetrics?: { resource: { attributes: { key: string; value: { stringValue: string } }[] } }[]
    }
    const resources = envelope.resourceLogs ?? envelope.resourceMetrics ?? []
    expect(resources).toHaveLength(1)
    const attributes = Object.fromEntries(resources[0]!.resource.attributes.map(({ key, value }) => [key, value.stringValue]))
    expect(attributes).toMatchObject({ 'service.name': 'test', 'service.version': '1.0' })
    expect(attributes['deployment.environment.name']).toBe(environment || 'unknown')
  }
})

it.each([undefined, 'test'])('captures the Main sender environment once with explicit override %s', async (environment) => {
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_OTLP_URL', 'https://collector.example/v1/logs')
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_AUTHORIZATION', 'Basic fixture')
  vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', 'production')
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { calls.push(requestBody(init)); return new Response('{}') }))
  const userData = await mkdtemp(join(tmpdir(), 'insight-main-environment-'))
  directories.push(userData)
  const scope = environment === 'test' ? 'c63510366d17b17ec0fd73c2eb935ffd' : 'b08c9cd6c9996a1e34726c75564ec9f3'
  const home = join(userData, 'insight', 'accounts', scope, 'harness')
  await mkdir(home, { recursive: true })
  await writeFile(join(home, 'insight-analytics-preference.json'), JSON.stringify({
    enabled: true, version: 1, revision: randomUUID(), mainPid: process.pid,
  }))
  const account = { userId: 'fixture', environment: environment ?? 'production' }
  const sender = await createInsightDesktopTelemetry({ userData, serviceVersion: '1.0', ...(environment === undefined ? {} : { environment }) })
  if (sender === undefined) throw new Error('Expected a configured Main sender')
  senders.push(sender)
  vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', 'changed-after-creation')
  sender.record({ eventName: 'desktop_upgrade_click', channel: 'product', timestamp: Date.now() }, account)
  sender.metric({ name: 'main_process_rss_bytes', value: 1024, timestamp: Date.now() }, account)
  await sender.flush()
  expect(calls).toHaveLength(2)
  for (const point of observations(calls)) expect(point.resource['deployment.environment.name']).toBe(environment ?? 'production')
})

it('omits absent lifecycle content instead of exporting or fragmenting a synthetic null body', async () => {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { calls.push(requestBody(init)); return new Response('{}') }))
  const { sender } = await setup({ userId: 'owner', maxContentBytes: 1 })
  sender.record({ eventName: 'insight.session/restored', channel: 'runtime', timestamp: Date.now(),
    attributes: { session_id: 'session', run_id: 'run', source: 'resume' } })
  await sender.flush()
  const records = (JSON.parse(calls[0]!) as TestLogs).resourceLogs[0]!.scopeLogs[0]!.logRecords
  expect(records).toHaveLength(1)
  expect(records[0]).not.toHaveProperty('body')
  expect(scalarAttributes(records[0]!.attributes)).toMatchObject({ user_id: 'owner', session_id: 'session', run_id: 'run', source: 'resume' })
})

it('splits oversized UTF-8 content losslessly within the complete OTLP request byte limit', async () => {
  const requests: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { requests.push(requestBody(init)); return new Response('{}') }))
  const { sender } = await setup({ maxRequestBytes: 2000 })
  const body = { text: '你好🌈'.repeat(1000), result: 'preserved' }
  sender.record({ id: id('large'), eventName: 'assistant/message', channel: 'session', timestamp: Date.now(), body })
  await sender.flush()
  expect(requests.length).toBeGreaterThan(1)
  const fragments = requests.map((text) => {
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2000)
    return (JSON.parse(text) as TestLogs).resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!
  })
  const reconstructed = Buffer.concat(fragments.map(fragment => Buffer.from(JSON.parse(fragment.body.stringValue) as string, 'base64'))).toString('utf8')
  expect(JSON.parse(reconstructed)).toEqual(body)
  expect(new Set(fragments.map(fragment => fragment.attributes.find(attribute => attribute.key === 'log.record.uid')!.value.stringValue)).size).toBe(fragments.length)
})

it('exports approved metric samples through real OTLP Metrics with distinct instrument types', async () => {
  const calls: { url: string; body: string }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, body: requestBody(init) }); return new Response('{}') }))
  const { sender } = await setup({ maxExportBatchSize: 2 })
  for (const name of ['turn_duration_ms', 'main_process_rss_bytes', 'crash_count'] as const) sender.metric({ name, value: 12, timestamp: Date.now() })
  await sender.flush()
  expect(calls.every(call => call.url.endsWith('/v1/metrics'))).toBe(true)
  expect(calls).toHaveLength(2)
  const metrics = calls.flatMap(call => (JSON.parse(call.body) as TestMetrics).resourceMetrics[0]!.scopeMetrics[0]!.metrics)
  expect(metrics[0]!.histogram.dataPoints[0]!.sum).toBe(12)
  expect(metrics[1]!.gauge.dataPoints[0]!.asDouble).toBe(12)
  expect(metrics[2]!.sum.aggregationTemporality).toBe(1)
})

it('honors the content-fragment limit even when the complete record fits the HTTP request limit', async () => {
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
  const { sender } = await setup({ maxContentBytes: 32, maxRequestBytes: 4000 })
  sender.record({ eventName: 'assistant/message', channel: 'session', timestamp: Date.now(), body: '普通内容'.repeat(20) })
  await sender.flush()
  expect(bodies.length).toBeGreaterThan(1)
  for (const body of bodies) {
    const record = (JSON.parse(body) as TestLogs).resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!
    const fragment = JSON.parse(record.body.stringValue) as string
    expect(Buffer.from(fragment, 'base64').byteLength).toBeLessThanOrEqual(32)
  }
})

it('uses only the fixed account identity and strips submitted identity when inclusion is disabled', async () => {
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
  const { sender } = await setup()
  sender.metric({ name: 'crash_count', value: 1, timestamp: Date.now(), attributes: { user_id: 'spoofed' } })
  sender.record({ eventName: 'test', channel: 'runtime', timestamp: Date.now(), body: 'test', attributes: { user_id: 'spoofed' } })
  await sender.flush()
  expect(bodies.join('')).not.toContain('spoofed')
  expect(bodies.join('')).not.toContain('user_id')
  const { sender: fixed } = await setup({ userId: 'fixed-account' })
  fixed.metric({ name: 'crash_count', value: 1, timestamp: Date.now(), attributes: { user_id: 'spoofed' } })
  await fixed.flush()
  expect(bodies.at(-1)).toContain('fixed-account')
})

it.each([['darwin', 'darwin'], ['win32', 'windows'], ['linux', 'linux']])(
  'captures authoritative common fields and %s platform on every signal', async (platform, osType) => {
    const bodies: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
    const { sender } = await setup({ environment: 'test', platform, userId: 'business-user' })
    const forged = Object.fromEntries(['user_id', 'environment', 'app_version', 'platform', 'client_type', 'service.name',
      'service.version', 'deployment.environment.name', 'deployment.environment', 'os.type', 'app.platform',
      'user.id', 'enduser.id', 'service.environment', 'os.platform', 'app.version'].map(key => [key, 'forged']))
    sender.record({ eventName: 'test', channel: 'product', timestamp: Date.now(), body: 'test', attributes: { ...forged, stage: 'fixture', schema_version: 1 } })
    sender.metric({ name: 'crash_count', timestamp: Date.now(), value: 1, attributes: { ...forged, stage: 'fixture', schema_version: 1 } })
    await sender.flush()
    expect(observations(bodies)).toHaveLength(2)
    for (const observation of observations(bodies)) {
      expect(observation.attributes).toMatchObject({ user_id: 'business-user', stage: 'fixture', schema_version: 1 })
      for (const key of Object.keys(forged).filter(key => key !== 'user_id')) expect(Object.keys(observation.attributes)).not.toContain(key)
      expect(observation.resource).toEqual({ 'service.name': 'test', 'service.version': '1.0',
        'deployment.environment.name': 'test', 'os.type': osType, 'app.platform': 'desktop' })
      expect(Object.values(observation.attributes)).not.toContain('forged')
      expect(observation.attributes).not.toHaveProperty('user.id')
    }
  },
)

it('captures account transitions at admission and keeps preauthentication samples anonymous', async () => {
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
  const { sender } = await setup({ userId: 'previous-fixed-user', environment: 'production' })
  const account = { userId: 'first-user', environment: 'test' }
  sender.metric({ name: 'crash_count', value: 1, timestamp: Date.now() }, { environment: 'unknown' })
  sender.metric({ name: 'crash_count', value: 1, timestamp: Date.now() }, account)
  account.userId = 'second-user'; account.environment = 'production'
  sender.metric({ name: 'crash_count', value: 1, timestamp: Date.now() }, account)
  await sender.flush()
  const points = observations(bodies)
  expect(bodies).toHaveLength(3)
  expect(points[0]!.attributes).not.toHaveProperty('user_id')
  expect(points.map(point => [point.attributes.user_id, point.resource['deployment.environment.name']])).toEqual([
    [undefined, 'unknown'], ['first-user', 'test'], ['second-user', 'production'],
  ])
  expect(points.map(point => point.resource['deployment.environment.name'])).toEqual(['unknown', 'test', 'production'])
})

it('resolves Main deployment settings without introducing a collector fallback', async () => {
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_OTLP_URL', '')
  expect(await createInsightDesktopTelemetry({ serviceVersion: '1' })).toBeUndefined()
  expect(insightMetricsEndpoint('https://example.test/prefix/v1/logs')).toBe('https://example.test/prefix/v1/metrics')
  expect(() => insightMetricsEndpoint('https://example.test/custom')).toThrow('explicit')
  expect(insightMetricsEndpoint('https://example.test/custom', 'https://metric.test/')).toBe('https://metric.test/')
})

it('packs logs within the batch count and isolates request-limit poison pills', async () => {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { calls.push(requestBody(init)); return new Response('{}') }))
  const { sender } = await setup({ maxExportBatchSize: 2, maxRequestBytes: 4000 })
  for (let i = 0; i < 3; i++) {
    sender.record({ id: id(`batch-${i}`), eventName: 'model_switch', channel: 'product', timestamp: Date.now(), body: `item-${i}` })
  }
  await sender.flush()
  expect(calls).toHaveLength(2)
  const records = calls.flatMap(body => (JSON.parse(body) as TestLogs).resourceLogs[0]!.scopeLogs[0]!.logRecords)
  expect(records).toHaveLength(3)

  const tightCalls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { tightCalls.push(requestBody(init)); return new Response('{}') }))
  const { sender: tight } = await setup({ maxRequestBytes: 1400 })
  tight.record({ id: id('poison'), eventName: 'x'.repeat(800), channel: 'product', timestamp: Date.now(), body: 'too-big' })
  tight.record({ id: id('healthy'), eventName: 'ok', channel: 'product', timestamp: Date.now(), body: 'ok' })
  await tight.flush()
  expect(tightCalls.some(body => body.includes('healthy'))).toBe(true)
})

it('drops observations when either queue bound is reached while retaining operational history', async () => {
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
  const { sender } = await setup({ maxQueueSize: 1, maxQueueBytes: 1000 })
  sender.record({ id: id('first'), eventName: 'accepted', channel: 'runtime', timestamp: Date.now(), body: 'one' })
  sender.record({ id: id('second'), eventName: 'overflow', channel: 'runtime', timestamp: Date.now(), body: 'two' })
  expect((await sender.readRecords({ since: 0 })).map(record => record.id)).toEqual(['first', 'second'])
  await sender.flush()
  expect(bodies.join('')).toContain('first')
  expect(bodies.join('')).not.toContain('second')
  expect(observations(bodies).map(point => point.name)).toEqual(['log'])

  const { sender: byteBound } = await setup({ maxQueueBytes: 100 })
  byteBound.record({ eventName: 'large', channel: 'session', timestamp: Date.now(), body: 'x'.repeat(1000) })
  await byteBound.flush()
  expect(bodies.join('')).not.toContain('x'.repeat(1000))
  expect(bodies).toHaveLength(1)
})

it('preserves IDs and account snapshots across finite retry attempts, then frees capacity', async () => {
  const logBodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('https://collector.example/v1/logs')
    logBodies.push(requestBody(init)); return new Response('{}', { status: 503 })
  }))
  const { sender } = await setup({ maxQueueSize: 1, maxExportAttempts: 3 })
  const account = { userId: 'before', environment: 'test' }
  sender.record({ id: id('stable'), eventName: 'test', channel: 'session', timestamp: Date.now(), body: 'content' }, account)
  account.userId = 'after'; account.environment = 'production'
  await sender.flush(); await sender.flush(); await sender.flush(); await sender.flush()
  expect(logBodies).toHaveLength(3)
  expect(logBodies.every(body => body.includes('stable') && body.includes('before') && !body.includes('after'))).toBe(true)
  sender.record({ id: id('new'), eventName: 'test', channel: 'session', timestamp: Date.now(), body: 'new' })
  await sender.flush()
  expect(logBodies.at(-1)).toContain('new')
})

it('exhausts failed exports without generating additional telemetry requests', async () => {
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}', { status: 503 }) }))
  const { sender, options } = await setup({ maxQueueSize: 1, maxExportAttempts: 2 })
  sender.record({ eventName: 'one', channel: 'session', timestamp: Date.now() })
  sender.record({ eventName: 'two', channel: 'session', timestamp: Date.now() })
  for (let index = 0; index < 5; index++) await sender.flush()
  expect(bodies.filter(body => body.includes('"eventName":"one"'))).toHaveLength(2)
  expect(bodies).toHaveLength(2)
  expect(observations(bodies).map(point => point.name)).toEqual(['log', 'log'])
  expect(options.onWarning).toHaveBeenCalledTimes(2)
})

it('stops admission and clears in-memory history on shutdown', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  const { sender } = await setup()
  sender.record({ eventName: 'error', channel: 'runtime', timestamp: Date.now(), body: 'retained' })
  expect(await sender.readRecords({ since: 0 })).toHaveLength(1)
  await sender.shutdown(); await sender.shutdown()
  sender.record({ eventName: 'later', channel: 'runtime', timestamp: Date.now() })
  expect(await sender.readRecords({ since: 0 })).toEqual([])
})

it('never accesses or removes an existing telemetry directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-untouched-'))
  directories.push(directory)
  const path = join(directory, 'old-spool.json')
  await writeFile(path, 'existing records')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  const { sender } = await setup()
  sender.record({ eventName: 'one', channel: 'product', timestamp: Date.now() })
  await sender.flush(); await sender.shutdown()
  expect(await readFile(path, 'utf8')).toBe('existing records')
})

it('retries an entire fragmented record with the same fragment identities', async () => {
  const bodies: string[] = []
  let logAttempts = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('https://collector.example/v1/logs')
    bodies.push(requestBody(init)); logAttempts++
    return new Response('{}', { status: logAttempts === 2 ? 503 : 200 })
  }))
  const { sender } = await setup({ maxContentBytes: 40, maxRequestBytes: 1800, maxExportAttempts: 2 })
  sender.record({ id: id('fragmented'), eventName: 'assistant/message', channel: 'session', timestamp: Date.now(), body: '数据'.repeat(40) })
  await sender.flush(); await sender.flush()
  const records = bodies.map(body => (JSON.parse(body) as TestLogs).resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!)
  const first = scalarAttributes(records[0]!.attributes)
  const repeated = scalarAttributes(records[2]!.attributes)
  expect(first['log.record.uid']).toBe(repeated['log.record.uid'])
  expect(first['insight.fragment.id']).toBe('fragmented')
  const complete = records.slice(2).map(record => Buffer.from(JSON.parse(record.body.stringValue) as string, 'base64'))
  expect(JSON.parse(Buffer.concat(complete).toString())).toBe('数据'.repeat(40))
})

it('counts in-flight records against capacity until the request settles', async () => {
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    bodies.push(requestBody(init))
    if (url.endsWith('/v1/logs')) await gate
    return new Response('{}')
  }))
  const { sender } = await setup({ maxQueueSize: 1 })
  sender.record({ id: id('flight'), eventName: 'one', channel: 'session', timestamp: Date.now() })
  const pending = sender.flush()
  sender.record({ id: id('over'), eventName: 'two', channel: 'session', timestamp: Date.now() })
  release?.()
  await pending
  expect(bodies.join('')).toContain('flight')
  expect(bodies.join('')).not.toContain('"eventName":"two"')
  expect(observations(bodies).map(point => point.name)).toEqual(['log'])
})

it('bounds shutdown even when an exporter ignores cancellation', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Promise<Response>(() => {})))
  const { sender } = await setup({ shutdownTimeoutMillis: 20 })
  sender.record({ eventName: 'inflight', channel: 'runtime', timestamp: Date.now() })
  const keepAlive = setTimeout(() => {}, 1000)
  try {
    await sender.shutdown()
    expect(await sender.readRecords({ since: 0 })).toEqual([])
    expect(sender.enabled()).toBe(false)
  } finally { clearTimeout(keepAlive) }
})

it('bounds operational history by bytes and age independently of export', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
  try {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
    const { sender } = await setup({ retentionMillis: 1000, maxHistoryBytes: 500 })
    sender.record({ eventName: 'old', channel: 'runtime', timestamp: 100_000, body: 'first' })
    sender.record({ eventName: 'new', channel: 'runtime', timestamp: 100_000, body: 'second' })
    expect(sender.historyIncomplete).toBe(true)
    expect((await sender.readRecords({ since: 0 })).map(record => record.eventName)).toEqual(['new'])
    clock.mockReturnValue(101_001)
    expect(await sender.readRecords({ since: 0 })).toEqual([])
  } finally { clock.mockRestore() }
})

it('checks the policy before reading observations and clears unsent work on revocation', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'))
  vi.stubGlobal('fetch', fetch)
  let allowed = true
  const policy = { accept: vi.fn(() => allowed), canSend: vi.fn(() => allowed), dispose: vi.fn() }
  const { sender } = await setup({ policy })
  sender.record({ eventName: 'queued', channel: 'product', timestamp: Date.now() })
  allowed = false
  sender.record({ eventName: 'denied', channel: 'product', timestamp: Date.now(),
    get body(): never { throw new Error('denied content was read') } })
  sender.metric({ name: 'crash_count', value: 1, timestamp: Date.now() })
  await sender.flush()
  allowed = true
  await sender.flush()
  expect(fetch).not.toHaveBeenCalled()
  sender.record({ eventName: 'new', channel: 'product', timestamp: Date.now() })
  await sender.flush()
  expect(fetch).toHaveBeenCalledOnce()
  expect(requestBody(fetch.mock.calls[0]![1])).toContain('new')
  await sender.shutdown()
  expect(policy.dispose).toHaveBeenCalledOnce()
})

it('cancels an in-flight fragment and never continues its remaining fragments after re-enabling', async () => {
  const firstRequest = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const bodies: string[] = []
  let signal: AbortSignal | undefined
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => {
    bodies.push(requestBody(init))
    if (bodies.length === 1) {
      signal = init.signal ?? undefined
      firstRequest.resolve(undefined)
      await release.promise
    }
    return new Response('{}')
  }))
  const { sender } = await setup({ maxContentBytes: 40, maxRequestBytes: 1800 })
  sender.record({ id: id('old'), eventName: 'old', channel: 'session', timestamp: Date.now(), body: 'x'.repeat(500) })
  const oldFlush = sender.flush()
  await firstRequest.promise
  sender.revoke()
  expect(signal?.aborted).toBe(true)
  sender.record({ id: id('new'), eventName: 'new', channel: 'session', timestamp: Date.now() })
  await sender.flush()
  release.resolve(undefined)
  await oldFlush
  expect(bodies).toHaveLength(2)
  expect(bodies[0]).toContain('old')
  expect(bodies[1]).toContain('new')
  await sender.flush()
  expect(bodies).toHaveLength(2)
})

it('handles a policy that revokes synchronously during admission and export checks', async () => {
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
  let revokeOnAdmission = false
  let revokeOnExport = false
  const policy = {
    accept: () => {
      if (revokeOnAdmission) { revokeOnAdmission = false; sender.revoke() }
      return true
    },
    canSend: () => {
      if (revokeOnExport) { revokeOnExport = false; sender.revoke() }
      return true
    },
    dispose: () => {},
  }
  const { sender } = await setup({ policy })
  sender.record({ id: id('first'), eventName: 'first', channel: 'session', timestamp: Date.now() })
  revokeOnAdmission = true
  sender.record({ id: id('second'), eventName: 'second', channel: 'session', timestamp: Date.now() })
  await sender.flush()
  expect(bodies.join('')).not.toContain('first')
  expect(bodies.join('')).toContain('second')
  sender.record({ id: id('third'), eventName: 'third', channel: 'session', timestamp: Date.now() })
  revokeOnExport = true
  await sender.flush()
  expect(bodies.join('')).not.toContain('third')
})
