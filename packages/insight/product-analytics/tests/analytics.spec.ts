import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { EventLogOptions, OTelEventRecord } from '@deepseek-ai/dsh-otel'
import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, expect, it, vi } from 'vitest'
import type { InsightAnalyticsEventId } from '../src/types.ts'
import Analytics from '../src/index.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })

const collector = { endpoint: 'http://127.0.0.1:4318/v1/logs', authorization: 'Basic fixture', serviceVersion: '1' }
const event = {
  eventName: 'model_switch' as const,
  attributes: { switch_from: 'a', switch_to: 'b' },
  timestamp: 1234,
  id: brandString<InsightAnalyticsEventId>('fixture-id'),
}

async function setup(options: Record<string, unknown> = {}) {
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  const emit = vi.fn<(record: OTelEventRecord) => void>()
  const shutdown = vi.fn(async (_signal?: AbortSignal) => {})
  const createEventReporter = vi.fn((_options: EventLogOptions) => ({ emit, shutdown }))
  ctx.provide('otel', { createEventReporter } as never)
  const fiber = await ctx.plugin(Analytics, options)
  return { ctx, fiber, emit, shutdown, createEventReporter }
}

it('stays inactive without collector configuration and never creates a reporter', async () => {
  const { ctx, createEventReporter } = await setup()
  expect(ctx.insightAnalytics.enabled()).toBe(false)
  ctx.insightAnalytics.report(event)
  expect(createEventReporter).not.toHaveBeenCalled()
})

it('preserves available user IDs on all record submission paths by default', async () => {
  const { ctx, emit } = await setup({ ...collector, enabled: true })
  const attributes = { ...event.attributes, user_id: 'fixture-user' }
  ctx.insightAnalytics.report({ ...event, attributes })
  ctx.insightAnalytics.track('model_switch', attributes)
  expect(emit.mock.calls.map(([record]) => record.attributes?.user_id)).toEqual(['fixture-user', 'fixture-user'])
})

it('omits user IDs when includeUserId is false without changing the caller event', async () => {
  const { ctx, emit } = await setup({ ...collector, enabled: true, includeUserId: false })
  const attributes = { ...event.attributes, user_id: 'fixture-user' }
  ctx.insightAnalytics.report({ ...event, attributes })
  expect(emit).toHaveBeenCalledOnce()
  expect(emit.mock.calls[0]![0].attributes).not.toHaveProperty('user_id')
  expect(attributes.user_id).toBe('fixture-user')
})

it('preserves the event identity and timestamp through the explicitly authenticated reporter', async () => {
  const { ctx, fiber, emit, shutdown, createEventReporter } = await setup({ ...collector, enabled: true })
  expect(createEventReporter).not.toHaveBeenCalled()
  ctx.insightAnalytics.report(event)
  expect(createEventReporter).toHaveBeenCalledOnce()
  expect(createEventReporter.mock.calls[0]?.[0]).toMatchObject({
    exporter: { url: collector.endpoint, headers: { authorization: collector.authorization } },
    resourceAttributes: { 'service.name': 'dsh', 'service.version': '1' },
  })
  expect(emit).toHaveBeenCalledExactlyOnceWith({
    eventName: 'model_switch', body: 'model_switch', timestamp: 1234,
    attributes: { switch_from: 'a', switch_to: 'b', 'log.record.uid': 'fixture-id', schema_version: 1 },
  })
  await fiber.dispose()
  expect(shutdown).toHaveBeenCalledOnce()
  expect(ctx.get('insightAnalytics')).toBeUndefined()
})

it.each([
  { enabled: true },
  { endpoint: collector.endpoint },
  { ...collector, endpoint: 'broken' },
  { ...collector, endpoint: 'ftp://localhost/' },
  { ...collector, endpoint: 'http://user:secret@localhost/' },
  { ...collector, authorization: 'Basic bad\nheader' },
  { ...collector, maxQueueSize: 1, maxExportBatchSize: 2 },
])('rejects invalid collector settings', async (options) => {
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  ctx.provide('otel', { createEventReporter: vi.fn() } as never)
  await expect(ctx.plugin(Analytics, options)).rejects.toThrow()
})

it('applies live policy changes before accepting new events', async () => {
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  const emit = vi.fn<(record: OTelEventRecord) => void>()
  const shutdown = vi.fn(async () => {})
  const createEventReporter = vi.fn(() => ({ emit, shutdown }))
  ctx.provide('otel', { createEventReporter } as never)
  ctx.baseUrl = 'file:///'
  await ctx.plugin(Loader).await()
  ctx.loader.builtins.analytics = { default: Analytics }
  const entries = [{ id: 'insight-analytics', name: 'cordis:analytics', config: { ...collector, enabled: false } }]
  await ctx.loader.root.update(entries)
  await ctx.loader.await()
  const analytics = ctx.insightAnalytics
  const fiber = ctx.loader.resolve('insight-analytics').fiber
  const lifetime = new AbortController()
  cleanup.push(async () => { lifetime.abort() })
  const policy = analytics.watchPolicy(lifetime.signal)[Symbol.asyncIterator]()
  expect(await policy.next()).toEqual({ value: false, done: false })
  analytics.report(event)
  expect(createEventReporter).not.toHaveBeenCalled()
  const enabled = policy.next()
  await ctx.loader.root.update([{ ...entries[0]!, config: { ...collector, enabled: true } }])
  await ctx.loader.await()
  expect(await enabled).toEqual({ value: true, done: false })
  expect(ctx.loader.resolve('insight-analytics').fiber).toBe(fiber)
  analytics.report(event)
  expect(emit).toHaveBeenCalledOnce()
  const disabled = policy.next()
  await ctx.loader.root.update(entries)
  await ctx.loader.await()
  expect(await disabled).toEqual({ value: false, done: false })
  analytics.report(event)
  expect(emit).toHaveBeenCalledOnce()
  lifetime.abort()
  await policy.return?.()
})

it('assigns a fresh event ID to Host events and stops intake on unload', async () => {
  const { ctx, fiber, emit } = await setup({ ...collector, enabled: true })
  const analytics = ctx.insightAnalytics
  analytics.track('model_switch', event.attributes, 456)
  analytics.track('model_switch', event.attributes, 457)
  expect(emit).toHaveBeenCalledTimes(2)
  const first = emit.mock.calls[0]![0]
  const second = emit.mock.calls[1]![0]
  expect(first.timestamp).toBe(456)
  expect(first.attributes?.['log.record.uid']).toMatch(/^[0-9a-f-]{36}$/)
  expect(second.attributes?.['log.record.uid']).not.toBe(first.attributes?.['log.record.uid'])
  await fiber.dispose()
  analytics.track('model_switch', event.attributes)
  expect(emit).toHaveBeenCalledTimes(2)
})

it('accepts events from another plugin that injects only the public service', async () => {
  const { ctx, emit } = await setup({ ...collector, enabled: true })
  await ctx.plugin({
    inject: ['insightAnalytics'],
    apply(consumer: Context) { consumer.insightAnalytics.track('model_switch', event.attributes, 789) },
  })
  expect(emit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ timestamp: 789 }))
})


it.each(['create', 'emit'] as const)('contains %s failures without logging private error details', async (stage) => {
  const { ctx, emit, createEventReporter } = await setup({ ...collector, enabled: true })
  const warn = vi.spyOn(ctx.logger, 'warn')
  const failure = new Error('private-token-from-exporter')
  if (stage === 'create') createEventReporter.mockImplementationOnce(() => { throw failure })
  else emit.mockImplementationOnce(() => { throw failure })
  expect(() => { ctx.insightAnalytics.report(event) }).not.toThrow()
  expect(warn).toHaveBeenCalledExactlyOnceWith('Insight analytics submission failed; event was dropped')
  expect(JSON.stringify(warn.mock.calls)).not.toContain('private-token-from-exporter')
  expect(JSON.stringify(warn.mock.calls)).not.toContain(collector.authorization)
  warn.mockRestore()
})

it('reports exporter failures without logging private error details', async () => {
  const { ctx, createEventReporter } = await setup({ ...collector, enabled: true })
  const warn = vi.spyOn(ctx.logger, 'warn')
  ctx.insightAnalytics.report(event)
  createEventReporter.mock.calls[0]![0].onFailure('private-collector-message', new Error('private-token'))
  expect(warn).toHaveBeenCalledExactlyOnceWith('Insight analytics export failed; events may be lost')
  expect(JSON.stringify(warn.mock.calls)).not.toContain('private-')
  expect(JSON.stringify(warn.mock.calls)).not.toContain(collector.authorization)
  warn.mockRestore()
})

it('aborts at the shutdown deadline and waits for the reporter to settle', async () => {
  vi.useFakeTimers()
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  const entered = Promise.withResolvers<AbortSignal>()
  const settle = Promise.withResolvers<undefined>()
  const shutdown = vi.fn(async (signal: AbortSignal) => { entered.resolve(signal); await settle.promise })
  ctx.provide('otel', { createEventReporter: () => ({ emit: vi.fn(), shutdown }) } as never)
  try {
    const fiber = await ctx.plugin(Analytics, { ...collector, enabled: true, shutdownTimeoutMillis: 50 })
    ctx.insightAnalytics.report(event)
    let disposed = false
    const disposal = fiber.dispose().then(() => { disposed = true })
    const signal = await entered.promise
    expect(signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(50)
    expect(signal.aborted).toBe(true)
    expect(disposed).toBe(false)
    settle.resolve(undefined)
    await disposal
    expect(disposed).toBe(true)
    expect(shutdown).toHaveBeenCalledOnce()
  } finally {
    settle.resolve(undefined)
    vi.useRealTimers()
  }
})

it('ends policy subscribers when the service is disposed', async () => {
  const { ctx, fiber } = await setup({ ...collector, enabled: true })
  const policy = ctx.insightAnalytics.watchPolicy(new AbortController().signal)[Symbol.asyncIterator]()
  expect(await policy.next()).toEqual({ value: true, done: false })
  const next = policy.next()
  await fiber.dispose()
  expect(await next).toEqual({ value: undefined, done: true })
})

it.each([
  { endpoint: undefined, authorization: undefined, enabled: false },
  { endpoint: '', authorization: '', enabled: false },
  { endpoint: collector.endpoint, authorization: undefined, enabled: false },
  { endpoint: undefined, authorization: collector.authorization, enabled: false },
  { endpoint: collector.endpoint, authorization: '', enabled: false },
  { endpoint: '', authorization: collector.authorization, enabled: false },
  { endpoint: collector.endpoint, authorization: collector.authorization, enabled: true },
])('loads the real bundle patch with endpoint=$endpoint authorization=$authorization', async ({ endpoint, authorization, enabled }) => {
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_OTLP_URL', endpoint)
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_AUTHORIZATION', authorization)
  vi.stubEnv('DSH_CLIENT_VERSION', 'dsh-runtime-version')
  vi.stubEnv('INSIGHT_DESKTOP_VERSION', 'actual-product-version')
  cleanup.push(async () => { vi.unstubAllEnvs() })
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  const emit = vi.fn<(record: OTelEventRecord) => void>()
  const shutdown = vi.fn(async () => {})
  const createEventReporter = vi.fn((_options: EventLogOptions) => ({ emit, shutdown }))
  ctx.provide('otel', { createEventReporter } as never)
  ctx.baseUrl = 'file:///'
  await ctx.plugin(Loader).await()
  ctx.loader.builtins.analytics = { default: Analytics }
  const rows = loadOverlayPatches('insight-analytics', fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)))
    .flatMap(patch => patch.insert ?? [])
  expect(rows).toHaveLength(1)
  await ctx.loader.root.update(rows.map(row => ({ ...row, name: 'cordis:analytics' })))
  await ctx.loader.await()
  expect(ctx.insightAnalytics.enabled()).toBe(enabled)
  ctx.insightAnalytics.report(event)
  if (enabled) {
    expect(createEventReporter).toHaveBeenCalledOnce()
    expect(createEventReporter.mock.calls[0]![0].resourceAttributes['service.version']).toBe('actual-product-version')
    expect(emit).toHaveBeenCalledOnce()
  } else {
    expect(createEventReporter).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
  }
})
