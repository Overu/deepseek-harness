import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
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
  const directory = overrides.directory ?? await mkdtemp(join(tmpdir(), 'insight-delivery-'))
  if (!directories.includes(directory)) directories.push(directory)
  const options: InsightDeliveryOptions = { directory, endpoint: 'https://collector.example/v1/logs',
    metricsEndpoint: 'https://collector.example/v1/metrics', authorization: 'Bearer collector-secret',
    serviceVersion: '1.0', serviceName: 'test', maxQueueSize: 20, maxQueueBytes: 1000000, maxExportBatchSize: 20,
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
interface TestHealthEnvelope {
  resourceMetrics?: { scopeMetrics: { metrics: {
    name: string
    sum: { dataPoints: { asDouble: number; attributes: { key: string; value: { stringValue: string } }[] }[] }
  }[] }[] }[]
}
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
function healthSamples(bodies: readonly string[]) {
  return bodies.flatMap(body => (JSON.parse(body) as TestHealthEnvelope).resourceMetrics ?? [])
    .flatMap(resource => resource.scopeMetrics).flatMap(scope => scope.metrics)
    .filter(metric => metric.name === 'otlp_export_failed' || metric.name === 'otlp_export_dropped')
    .flatMap(metric => metric.sum.dataPoints.map(point => ({ name: metric.name, value: point.asDouble,
      attributes: Object.fromEntries(point.attributes.filter(attribute => ['signal', 'channel', 'reason'].includes(attribute.key))
        .map(attribute => [attribute.key, attribute.value.stringValue])) })))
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
  const directory = await mkdtemp(join(tmpdir(), 'insight-main-environment-'))
  directories.push(directory)
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_OTLP_URL', 'https://collector.example/v1/logs')
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_AUTHORIZATION', 'Basic fixture')
  vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', 'production')
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { calls.push(requestBody(init)); return new Response('{}') }))
  const sender = await createInsightDesktopTelemetry({ directory, serviceVersion: '1.0', ...(environment === undefined ? {} : { environment }) })
  if (sender === undefined) throw new Error('Expected a configured Main sender')
  senders.push(sender)
  vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', 'changed-after-creation')
  sender.record({ eventName: 'desktop_app_launch', channel: 'product', timestamp: Date.now(), body: 'desktop_app_launch' })
  sender.metric({ name: 'main_process_rss_bytes', value: 1024, timestamp: Date.now() })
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

it('persists only redacted data before delivery and retains acknowledged operational history', async () => {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { calls.push(requestBody(init)); return new Response('{}') }))
  const { sender, options } = await setup({ userId: 'user-42' })
  const timestamp = Date.now()
  sender.record({ id: id('event-1'), eventName: 'runtime/error', channel: 'runtime', timestamp,
    body: { password: 'local-secret', text: 'preserved reasoning', input_tokens: 10,
      stream: [{ type: 'text-chunks', index: 0, time0: timestamp, dt: [1], texts: ['Bearer ', 'stream-secret'] }] },
    attributes: { 'session.id': 's1' } })
  await sender.whenDurable(id('event-1'))
  const instances = await readdir(join(options.directory, 'instances'))
  const pendingDirectory = join(options.directory, 'instances', instances[0]!, 'pending')
  const pending = await readdir(pendingDirectory)
  const disk = await readFile(join(pendingDirectory, pending[0]!), 'utf8')
  expect(disk).not.toContain('local-secret'); expect(disk).toContain('preserved reasoning')
  expect(disk).not.toContain('stream-secret')
  expect(calls).toHaveLength(0)
  await sender.flush()
  expect(calls[0]).toContain('user-42'); expect(calls[0]).toContain('log.record.uid')
  expect(await readdir(pendingDirectory)).toEqual([])
  expect(await sender.readRecords({ since: timestamp, sessionId: 's1' })).toMatchObject([{ id: 'event-1', body: { password: '[REDACTED]' } }])
  expect(await sender.readRecords({ since: timestamp, sessionId: 'other' })).toEqual([])
  await sender.shutdown()
  const { sender: next } = await setup({ directory: options.directory })
  next.record({ id: id('event-1'), eventName: 'runtime/error', channel: 'runtime', timestamp, body: 'duplicate' })
  await next.flush()
  expect(calls).toHaveLength(1)
  expect(await next.readRecords({ since: timestamp })).toHaveLength(1)
})

it('retains partial or unknown acknowledgements and recovers a closed writer using the same stable identity', async () => {
  const send = vi.fn(async (_url: unknown, _init: RequestInit) => new Response('{"partialSuccess":{"rejectedLogRecords":"1"}}'))
  vi.stubGlobal('fetch', send)
  const { sender, options } = await setup()
  sender.record({ id: id('retry-id'), eventName: 'user/message', channel: 'session', timestamp: Date.now(), body: 'full content' })
  await sender.whenDurable(id('retry-id'))
  await expect(sender.flush()).rejects.toThrow('partial success')
  await sender.shutdown()
  send.mockImplementation(async () => new Response('{}'))
  const { sender: next } = await setup({ directory: options.directory })
  await next.flush()
  const bodies = send.mock.calls.map(call => requestBody(call[1])).filter(body => body.includes('retry-id'))
  expect(bodies.length).toBeGreaterThan(1)
  expect(await next.readRecords({ since: Date.now() - 1000 })).toEqual([])
})

it('does not steal a live writer queue and rejects intake when disabled, full or closing', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  const { sender, options } = await setup({ maxQueueSize: 1 })
  sender.record({ id: id('first'), eventName: 'test', channel: 'product', timestamp: Date.now(), body: 'one' })
  expect(() =>{  sender.record({ eventName: 'test', channel: 'product', timestamp: Date.now(), body: 'two' }) }).toThrow('full')
  await sender.whenDurable(id('first'))
  const { sender: concurrent } = await setup({ directory: options.directory })
  await concurrent.flush()
  expect(fetch).not.toHaveBeenCalled()
  const { sender: disabled } = await setup({ enabled: () => false })
  expect(() =>{  disabled.record({ eventName: 'test', channel: 'product', timestamp: Date.now(), body: 'no' }) }).toThrow('disabled')
  await sender.shutdown()
  expect(() =>{  sender.metric({ name: 'crash_count', value: 1, timestamp: Date.now() }) }).toThrow('closing')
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

it('uses a distinct fragment plan after recovery changes chunk boundaries and reconstructs the complete new plan', async () => {
  let phase = 'first'
  let firstAttempts = 0
  const logs: { phase: string; uid: string; fragment: string; plan: string }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/v1/metrics')) return new Response('{}')
    const body = requestBody(init)
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(phase === 'first' ? 2000 : 1800)
    const record = (JSON.parse(body) as TestLogs).resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!
    logs.push({ phase, uid: record.attributes.find(attribute => attribute.key === 'log.record.uid')!.value.stringValue,
      fragment: JSON.parse(record.body.stringValue) as string,
      plan: record.attributes.find(attribute => attribute.key === 'insight.fragment.plan')!.value.stringValue })
    if (phase === 'first') { firstAttempts++; return new Response('{}', { status: firstAttempts === 1 ? 200 : 503 }) }
    return new Response('{}')
  }))
  const { sender, options } = await setup({ maxContentBytes: 128, maxRequestBytes: 2000 })
  const body = { text: '完整内容🌈'.repeat(50) }
  sender.record({ id: id('replanned'), eventName: 'assistant/message', channel: 'session', timestamp: Date.now(), body })
  await expect(sender.flush()).rejects.toThrow('HTTP 503')
  await sender.shutdown()
  phase = 'next'
  const { sender: recovered } = await setup({ directory: options.directory, maxContentBytes: 64, maxRequestBytes: 1800 })
  await recovered.flush()
  const original = logs.find(log => log.phase === 'first')!
  const complete = logs.filter(log => log.phase === 'next')
  expect(complete[0]!.plan).not.toBe(original.plan)
  const payloadByUid = new Map<string, string>()
  for (const log of logs) {
    if (payloadByUid.has(log.uid)) expect(log.fragment).toBe(payloadByUid.get(log.uid))
    payloadByUid.set(log.uid, log.fragment)
  }
  expect(JSON.parse(Buffer.concat(complete.map(log => Buffer.from(log.fragment, 'base64'))).toString('utf8'))).toEqual(body)
})

it('marks historical query gaps without counting local retention or repeated queries as export drops', async () => {
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
  const { sender, options } = await setup({ maxHistoryBytes: 10 })
  sender.record({ id: id('history'), eventName: 'runtime/error', channel: 'runtime', timestamp: Date.now(), body: 'error' })
  await sender.whenDurable(id('history'))
  expect(sender.historyIncomplete).toBe(true)
  expect(options.onWarning).toHaveBeenCalledWith(expect.stringContaining('evicted'))
  await sender.readRecords({ since: 0 })
  await sender.readRecords({ since: 0 })
  await sender.flush()
  expect(bodies).toHaveLength(1)
  expect(healthSamples(bodies)).toEqual([])
  expect(options.onWarning).toHaveBeenCalledWith(expect.stringContaining('retention'))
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

it('recovers captured identity and resources without borrowing replacement sender metadata', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
  const { sender, options } = await setup({ userId: 'original-user', environment: 'test', platform: 'win32', serviceVersion: 'old' })
  sender.metric({ id: id('captured-metric'), name: 'crash_count', value: 1, timestamp: Date.now() })
  sender.record({ id: id('captured-log'), eventName: 'test', channel: 'product', body: 'test', timestamp: Date.now() })
  await sender.shutdown()
  const [instance] = await readdir(join(options.directory, 'instances'))
  const pending = join(options.directory, 'instances', instance!, 'pending')
  for (const filename of await readdir(pending)) {
    const path = join(pending, filename)
    const entry = JSON.parse(await readFile(path, 'utf8')) as { input: { attributes: Record<string, string> } }
    Object.assign(entry.input.attributes, { environment: 'test', app_version: 'old', platform: 'win32',
      client_type: 'desktop', 'service.version': 'old', stage: 'historical' })
    await writeFile(path, JSON.stringify(entry))
  }
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
  const { sender: next } = await setup({ directory: options.directory, userId: 'replacement-user', environment: 'production',
    platform: 'darwin', serviceVersion: 'new', serviceName: 'replacement' })
  await next.flush()
  expect(observations(bodies)).toHaveLength(2)
  for (const point of observations(bodies)) {
    expect(point.attributes).toMatchObject({ user_id: 'original-user', stage: 'historical' })
    for (const key of ['environment', 'app_version', 'platform', 'client_type', 'service.version']) expect(Object.keys(point.attributes)).not.toContain(key)
    expect(point.resource).toMatchObject({ 'service.name': 'test', 'service.version': 'old',
      'deployment.environment.name': 'test', 'os.type': 'windows' })
  }
})

it('labels legacy spool metadata incomplete without applying the current account or deployment', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
  const { sender, options } = await setup()
  sender.metric({ id: id('legacy'), name: 'crash_count', value: 1, timestamp: Date.now() })
  await sender.shutdown()
  const [instance] = await readdir(join(options.directory, 'instances'))
  const pending = join(options.directory, 'instances', instance!, 'pending')
  const [filename] = await readdir(pending)
  const entry = JSON.parse(await readFile(join(pending, filename!), 'utf8')) as { resource?: object; input: { attributes: object } }
  delete entry.resource; entry.input.attributes = { user_id: 'recorded-user', platform: 'unproven-platform' }
  await writeFile(join(pending, filename!), JSON.stringify(entry))
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
  const { sender: next } = await setup({ directory: options.directory, userId: 'current-user', environment: 'production', serviceVersion: 'current' })
  await next.flush()
  const [point] = observations(bodies)
  expect(point!.attributes).toMatchObject({ user_id: 'recorded-user', 'metadata.incomplete': true })
  expect(point!.attributes).not.toHaveProperty('platform')
  expect(Object.values(point!.resource)).toEqual(Array.from({ length: 5 }, () => 'unknown'))
  expect(bodies.join('')).not.toContain('current-user')
})

it('keeps failure counters with the account context of each rejected observation', async () => {
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
  const { sender } = await setup({ maxQueueSize: 1, userId: 'fixed-user', environment: 'production' })
  sender.metric({ name: 'crash_count', value: 1, timestamp: Date.now() })
  for (const userId of ['first-user', 'second-user']) {
    expect(() => { sender.metric({ name: 'crash_count', value: 1, timestamp: Date.now() }, { userId, environment: 'test' }) }).toThrow('full')
  }
  await sender.flush()
  const health = observations(bodies).filter(point => point.name === 'otlp_export_dropped')
  expect(health.map(point => point.attributes.user_id)).toEqual(['first-user', 'second-user'])
  expect(health.every(point => point.resource['deployment.environment.name'] === 'test')).toBe(true)
  expect(health.every(point => !('environment' in point.attributes))).toBe(true)
})

it('does not attribute an unread oversized older spool record to the replacement account', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
  const { sender, options } = await setup({ userId: 'original-user' })
  sender.metric({ name: 'crash_count', value: 1, timestamp: Date.now() })
  await sender.shutdown()
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
  const { sender: next } = await setup({ directory: options.directory, userId: 'replacement-user', environment: 'production', maxQueueBytes: 1 })
  await next.flush()
  const health = observations(bodies).filter(point => point.name === 'otlp_export_failed')
  expect(health).toHaveLength(1)
  expect(health[0]!.attributes).toMatchObject({ reason: 'request-limit', 'metadata.incomplete': true })
  for (const key of ['environment', 'app_version', 'platform', 'client_type']) expect(health[0]!.attributes).not.toHaveProperty(key)
  expect(health[0]!.attributes).not.toHaveProperty('user_id')
  expect(Object.values(health[0]!.resource)).toEqual(Array.from({ length: 5 }, () => 'unknown'))
})

it('does not acknowledge a duplicate pending record when its initial disk write fails, and permits durable retry', async () => {
  const send = vi.fn(async () => new Response('{}'))
  vi.stubGlobal('fetch', send)
  const { sender, options } = await setup()
  const instances = await readdir(join(options.directory, 'instances'))
  const pendingDirectory = join(options.directory, 'instances', instances[0]!, 'pending')
  await rm(pendingDirectory, { recursive: true })
  const input = { id: id('failed-duplicate'), eventName: 'user/message', channel: 'session' as const,
    timestamp: Date.now(), body: 'canonical content' }
  sender.record(input)
  sender.record(input)
  await expect(sender.whenDurable(input.id)).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  await mkdir(pendingDirectory)
  sender.record(input)
  await expect(sender.whenDurable(input.id)).resolves.toBeUndefined()
  await sender.flush()
  expect(send).toHaveBeenCalledTimes(2)
})

it('compacts canonical acknowledgements into sequence ranges and recovers older queues incrementally within active limits', async () => {
  const send = vi.fn(async () => new Response('{}', { status: 503 }))
  vi.stubGlobal('fetch', send)
  const { sender, options } = await setup()
  const timestamp = Date.now()
  for (let seq = 1; seq <= 3; seq++) sender.record({ id: id(`canonical-${seq}`), eventName: 'user/message',
    channel: 'session', timestamp, body: { text: `question ${seq}` },
    attributes: { 'session.id': 'canonical', 'session.format_version': 4, 'event.seq': seq } })
  await sender.shutdown()
  send.mockImplementation(async () => new Response('{}'))
  const { sender: next } = await setup({ directory: options.directory, maxQueueSize: 1, maxHistoryBytes: 100 })
  await next.flush()
  const afterExport = send.mock.calls.length
  await next.shutdown()
  const { sender: restarted } = await setup({ directory: options.directory, maxHistoryBytes: 100 })
  for (let seq = 1; seq <= 3; seq++) restarted.record({ id: id(`canonical-${seq}`), eventName: 'user/message',
    channel: 'session', timestamp, body: 'replay',
    attributes: { 'session.id': 'canonical', 'session.format_version': 4, 'event.seq': seq } })
  await restarted.flush()
  expect(send.mock.calls.length).toBe(afterExport)
  const instances = await readdir(join(options.directory, 'instances'))
  const summaries = (await Promise.all(instances.map(async (instance) => {
    const directory = join(options.directory, 'instances', instance, 'canonical')
    return Promise.all((await readdir(directory)).map(async (file): Promise<unknown> => JSON.parse(await readFile(join(directory, file), 'utf8'))))
  }))).flat()
  expect(summaries).toContainEqual(expect.objectContaining({ ranges: [[1, 3]] }))
})

it('resolves Main deployment settings without introducing a collector fallback', async () => {
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_OTLP_URL', '')
  expect(await createInsightDesktopTelemetry({ directory: '/unused', serviceVersion: '1' })).toBeUndefined()
  expect(insightMetricsEndpoint('https://example.test/prefix/v1/logs')).toBe('https://example.test/prefix/v1/metrics')
  expect(() => insightMetricsEndpoint('https://example.test/custom')).toThrow('explicit')
  expect(insightMetricsEndpoint('https://example.test/custom', 'https://metric.test/')).toBe('https://metric.test/')
})

it('exports separate bounded product and session queue-overflow counters within each request byte limit', async () => {
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { bodies.push(requestBody(init)); return new Response('{}') }))
  const { sender } = await setup({ maxQueueSize: 1, maxRequestBytes: 1400 })
  sender.record({ eventName: 'accepted', channel: 'product', timestamp: Date.now(), body: 'accepted' })
  for (const channel of ['product', 'session'] as const) {
    expect(() => { sender.record({ eventName: 'overflow', channel, timestamp: Date.now(), body: 'retry' }) }).toThrow('full')
  }
  await sender.flush()
  expect(healthSamples(bodies)).toEqual(expect.arrayContaining([
    { name: 'otlp_export_dropped', value: 1, attributes: { signal: 'logs', channel: 'product', reason: 'queue-full' } },
    { name: 'otlp_export_dropped', value: 1, attributes: { signal: 'logs', channel: 'session', reason: 'queue-full' } },
  ]))
  expect(bodies.every(body => Buffer.byteLength(body) <= 1400)).toBe(true)
})

it('classifies HTTP rejection and malformed collector responses independently of payloads', async () => {
  const bodies: string[] = []
  let logAttempts = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    bodies.push(requestBody(init))
    if (url.endsWith('/v1/metrics')) return new Response('{}')
    logAttempts++
    return logAttempts === 1 ? new Response('private rejection', { status: 503 })
      : logAttempts === 2 ? new Response('private malformed collector response') : new Response('{}')
  }))
  const { sender, options } = await setup()
  sender.record({ eventName: 'test', channel: 'session', timestamp: Date.now(), body: 'session content' })
  await expect(sender.flush()).rejects.toThrow('HTTP 503')
  await expect(sender.flush()).rejects.toThrow('invalid JSON')
  await sender.flush()
  expect(healthSamples(bodies)).toEqual([
    { name: 'otlp_export_failed', value: 1, attributes: { signal: 'logs', channel: 'session', reason: 'http' } },
    { name: 'otlp_export_failed', value: 1, attributes: { signal: 'logs', channel: 'session', reason: 'invalid-response' } },
  ])
  expect(options.onWarning).not.toHaveBeenCalledWith(expect.stringContaining('private'))
})

it('retains the same health counter snapshot across its own export failures without recursively counting them', async () => {
  const bodies: string[] = []
  let healthAttempts = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    bodies.push(requestBody(init))
    if (!url.endsWith('/v1/metrics')) return new Response('{}')
    healthAttempts++
    return healthAttempts <= 2 ? new Response('{}', { status: 503 }) : new Response('{}')
  }))
  const { sender } = await setup({ maxQueueSize: 1, maxRequestBytes: 1400 })
  sender.record({ eventName: 'accepted', channel: 'session', timestamp: Date.now(), body: 'accepted' })
  expect(() => { sender.record({ eventName: 'overflow', channel: 'product', timestamp: Date.now(), body: 'retry' }) }).toThrow('full')
  await expect(sender.flush()).rejects.toThrow('HTTP 503')
  await expect(sender.flush()).rejects.toThrow('HTTP 503')
  await sender.flush()
  await sender.flush()
  expect(healthSamples(bodies)).toEqual(Array.from({ length: 3 }, () => ({ name: 'otlp_export_dropped', value: 1,
    attributes: { signal: 'logs', channel: 'product', reason: 'queue-full' } })))
  expect(healthAttempts).toBe(3)
})

it('attributes observed transport failures for approved metric samples to the metrics signal', async () => {
  const bodies: string[] = []
  let failSample = true
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => {
    const body = requestBody(init)
    bodies.push(body)
    if (body.includes('"name":"crash_count"') && failSample) { failSample = false; throw new TypeError('private network details') }
    return new Response('{}')
  }))
  const { sender, options } = await setup()
  sender.metric({ name: 'crash_count', value: 1, timestamp: Date.now() })
  await expect(sender.flush()).rejects.toThrow('transport did not return an acknowledgement')
  expect(healthSamples(bodies)).toEqual([
    { name: 'otlp_export_failed', value: 1, attributes: { signal: 'metrics', channel: 'metrics', reason: 'network' } },
  ])
  expect(options.onWarning).not.toHaveBeenCalledWith(expect.stringContaining('private'))
  await sender.flush()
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

it('does not taint historyIncomplete on wide readRecords queries and still flushes healthy records on shutdown after a prior write failure', async () => {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { calls.push(requestBody(init)); return new Response('{}') }))
  const { sender, options } = await setup({ userId: 'acct-1' })
  senders.pop()
  await sender.readRecords({ since: 0 })
  expect(sender.historyIncomplete).toBe(false)
  const instances = await readdir(join(options.directory, 'instances'))
  const pendingDir = join(options.directory, 'instances', instances[0]!, 'pending')
  await rm(pendingDir, { recursive: true })
  sender.record({ id: id('bad-write'), eventName: 'test', channel: 'product', timestamp: Date.now(), body: 'fail' })
  await expect(sender.whenDurable(id('bad-write'))).rejects.toThrow()
  await mkdir(pendingDir)
  sender.record({ id: id('good-write'), eventName: 'test', channel: 'product', timestamp: Date.now(), body: 'pass' })
  await sender.whenDurable(id('good-write'))
  await expect(sender.shutdown()).rejects.toThrow('could not be persisted')
  expect(calls.some(body => body.includes('good-write'))).toBe(true)
  expect(calls.some(body => body.includes('otlp_export_failed') && body.includes('acct-1'))).toBe(true)
})
