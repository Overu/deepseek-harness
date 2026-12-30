import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, expect, it, vi } from 'vitest'
import type { InsightAnalyticsEventId } from '../src/types.ts'
import type { InsightDeliveryOptions } from '../src/delivery.ts'
import type { InsightLogInput, InsightMetricInput, InsightTelemetryAccountSource } from '../src/telemetry-types.ts'
import Analytics from '../src/index.ts'

const delivery = vi.hoisted(() => ({
  record: vi.fn<(record: InsightLogInput) => void>(), metric: vi.fn<(sample: InsightMetricInput) => void>(),
  revoke: vi.fn(), shutdown: vi.fn(async () => {}), readRecords: vi.fn(),
  create: vi.fn<(options: InsightDeliveryOptions) => Promise<object>>(),
}))
vi.mock('../src/delivery.ts', () => ({ InsightDelivery: { create: delivery.create } }))

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})
const collector = { endpoint: 'http://127.0.0.1:4318/v1/logs', authorization: 'Basic fixture', serviceVersion: '1' }
const profile = { userId: 'host-user', environment: 'test', productVersion: 'profile-version', platform: process.platform }
const event = {
  eventName: 'model_switch' as const,
  attributes: { switch_from: 'a', switch_to: 'b' },
  timestamp: 1234,
  id: brandString<InsightAnalyticsEventId>('fixture-id'),
}

async function prepare() {
  const home = await mkdtemp(join(tmpdir(), 'insight-analytics-test-'))
  cleanup.push(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('DSH_HOME', home)
  delivery.create.mockResolvedValue(delivery)
  const ctx = new Context()
  const account = { getProfile: vi.fn<InsightTelemetryAccountSource['getProfile']>(async () => profile) }
  const accountFiber = await ctx.plugin((scope) => { scope.provide('insightAccount', account) })
  cleanup.push(() => ctx.fiber.dispose())
  return { ctx, home, account, accountFiber }
}

async function setup(options: Record<string, unknown> = {}) {
  const { ctx, home } = await prepare()
  const fiber = await ctx.plugin(Analytics, { spoolDirectory: join(home, 'spool'), ...options })
  return { ctx, fiber, home }
}

it('stays inactive without collector configuration and never creates delivery', async () => {
  const { ctx } = await setup()
  expect(ctx.insightAnalytics.enabled()).toBe(false)
  ctx.insightAnalytics.report(event)
  expect(delivery.create).not.toHaveBeenCalled()
})

it('binds delivery to the Host account and discards Client-supplied user IDs', async () => {
  const { ctx } = await setup({ ...collector, enabled: true })
  expect(delivery.create).toHaveBeenCalledOnce()
  expect(delivery.create.mock.calls[0]?.[0]).toMatchObject({
    userId: 'host-user', endpoint: collector.endpoint,
    metricsEndpoint: 'http://127.0.0.1:4318/v1/metrics', authorization: collector.authorization,
    environment: 'test', serviceVersion: 'profile-version', platform: process.platform,
  })
  const attributes = { ...event.attributes, user_id: 'caller-user' }
  ctx.insightAnalytics.report({ ...event, attributes })
  expect(delivery.record).toHaveBeenCalledExactlyOnceWith({
    id: event.id, eventName: event.eventName, channel: 'product', timestamp: 1234,
    body: event.eventName, attributes: { ...event.attributes, schema_version: 1 },
  })
  expect(attributes.user_id).toBe('caller-user')
})

it('does not bind user identity when includeUserId is disabled', async () => {
  const { ctx } = await setup({ ...collector, enabled: true, includeUserId: false })
  expect(delivery.create.mock.calls[0]?.[0]).not.toHaveProperty('userId')
  ctx.insightAnalytics.report({ ...event, attributes: { ...event.attributes, user_id: 'caller-user' } })
  expect(delivery.record.mock.calls[0]?.[0].attributes).not.toHaveProperty('user_id')
})

it('accepts the approved page surfaces and rejects invalid page names, surfaces and fields', async () => {
  const { ctx } = await setup({ ...collector, enabled: true })
  const attributes = { page_name: 'skill_picker', surface: 'menu', entry: 'composer', option_count: 0 }
  const report = ctx.insightAnalytics.report.bind(ctx.insightAnalytics)
  for (const fields of [attributes,
    { page_name: 'skill_center', surface: 'main_panel', entry: 'unknown' },
    { page_name: 'skill_detail', surface: 'dialog', source: 'official', target_id: 'pdf' },
    { page_name: 'canvas', surface: 'right_tab', target_id: '123' }]) {
    report({ ...event, eventName: 'page_view', attributes: fields } as never)
  }
  expect(delivery.record).toHaveBeenCalledTimes(4)
  expect(delivery.record.mock.calls[0]?.[0]).toMatchObject({ eventName: 'page_view', attributes })
  for (const fields of [
    { ...attributes, page_name: 'plugin_market' }, { ...attributes, surface: 'dialog' },
    { ...attributes, page_name: 'toString' }, { ...attributes, option_count: -1 },
    { ...attributes, option_count: 1.5 }, { ...attributes, option_count: '0' },
    { ...attributes, target_id: '' }, { ...attributes, source: 'local-path' },
    { ...attributes, entry: 'arbitrary' }, { ...attributes, description: 'not-approved' },
  ]) report({ ...event, eventName: 'page_view', attributes: fields } as never)
  expect(delivery.record).toHaveBeenCalledTimes(4)
})

it('does not start delivery when account IPC fails and never falls back to a stale identity file', async () => {
  const { ctx, home, account } = await prepare()
  await writeFile(join(home, 'insight-telemetry-identity.json'), JSON.stringify({ version: 1, userId: 'stale-user' }))
  account.getProfile.mockRejectedValueOnce(new Error('account unavailable'))
  await expect(ctx.plugin(Analytics, { ...collector, enabled: true, spoolDirectory: join(home, 'spool') })).rejects.toThrow()
  expect(delivery.create).not.toHaveBeenCalled()
})

it('cancels an unanswered account profile request when analytics unloads during initialization', async () => {
  const { ctx, home, account } = await prepare()
  const entered = Promise.withResolvers<undefined>()
  let profileSignal: AbortSignal | undefined
  account.getProfile.mockImplementationOnce(signal => new Promise((_resolve, reject) => {
    profileSignal = signal
    signal?.addEventListener('abort', () => { reject(new Error('account request cancelled')) }, { once: true })
    entered.resolve(undefined)
  }))
  const fiber = ctx.plugin(Analytics, { ...collector, enabled: true, spoolDirectory: join(home, 'spool') })
  await entered.promise
  expect(ctx.insightAnalytics.enabled()).toBe(false)
  await fiber.dispose()
  expect(profileSignal?.aborted).toBe(true)
  expect(delivery.create).not.toHaveBeenCalled()
})

it('cancels profile initialization when the account provider is withdrawn', async () => {
  const { ctx, home, account, accountFiber } = await prepare()
  const entered = Promise.withResolvers<undefined>()
  let profileSignal: AbortSignal | undefined
  account.getProfile.mockImplementationOnce(signal => new Promise((_resolve, reject) => {
    profileSignal = signal
    signal?.addEventListener('abort', () => { reject(new Error('account withdrawn')) }, { once: true })
    entered.resolve(undefined)
  }))
  const fiber = ctx.plugin(Analytics, { ...collector, enabled: true, spoolDirectory: join(home, 'spool') })
  await entered.promise
  await accountFiber.dispose()
  expect(profileSignal?.aborted).toBe(true)
  expect(delivery.create).not.toHaveBeenCalled()
  await fiber.dispose()
})

it('shuts down a delivery created after analytics has already unloaded', async () => {
  const { ctx, home } = await prepare()
  const entered = Promise.withResolvers<undefined>()
  const finishCreate = Promise.withResolvers<undefined>()
  const lateShutdown = vi.fn(async () => {})
  delivery.create.mockImplementationOnce(async () => {
    entered.resolve(undefined)
    await finishCreate.promise
    return {
      record: delivery.record, metric: delivery.metric, readRecords: delivery.readRecords,
      shutdown: lateShutdown, enabled: () => true, userId: () => 'account-user',
    }
  })
  const fiber = ctx.plugin(Analytics, { ...collector, enabled: true, spoolDirectory: join(home, 'spool') })
  await entered.promise
  const unloading = fiber.dispose()
  finishCreate.resolve(undefined)
  await unloading
  expect(lateShutdown).toHaveBeenCalledOnce()
})

it('contains intake failures without including private error details in warnings', async () => {
  const { ctx } = await setup({ ...collector, enabled: true })
  const warn = vi.spyOn(ctx.logger, 'warn')
  delivery.record.mockImplementationOnce(() => { throw new Error('private-token') })
  expect(() => { ctx.insightAnalytics.report(event) }).not.toThrow()
  expect(warn).toHaveBeenCalledExactlyOnceWith('Insight analytics submission failed; event was not admitted')
  expect(JSON.stringify(warn.mock.calls)).not.toContain('private-token')
  warn.mockRestore()
})

it.each([
  { enabled: true },
  { endpoint: collector.endpoint },
  { ...collector, endpoint: 'broken' },
  { ...collector, endpoint: 'ftp://localhost/' },
  { ...collector, endpoint: 'http://user:secret@localhost/' },
  { ...collector, authorization: 'Basic bad\nheader' },
  { ...collector, maxQueueSize: 1, maxExportBatchSize: 2 },
  { ...collector, sampleIntervalMillis: 0 },
  { ...collector, fpsThreshold: 0 },
  { ...collector, endpoint: 'http://localhost/custom' },
])('rejects invalid collector settings', async (options) => {
  const { ctx, home } = await prepare()
  await expect(ctx.plugin(Analytics, { spoolDirectory: join(home, 'spool'), ...options })).rejects.toThrow()
})

it('applies live policy changes before accepting new events and metrics', async () => {
  const { ctx, home } = await prepare()
  ctx.baseUrl = 'file:///'
  await ctx.plugin(Loader).await()
  ctx.loader.builtins.analytics = { default: Analytics }
  const config = { ...collector, spoolDirectory: join(home, 'spool'), enabled: false }
  const entries = [{ id: 'insight-analytics', name: 'cordis:analytics', config }]
  await ctx.loader.root.update(entries)
  await ctx.loader.await()
  const analytics = ctx.insightAnalytics
  const fiber = ctx.loader.resolve('insight-analytics').fiber
  const lifetime = new AbortController()
  cleanup.push(async () => { lifetime.abort() })
  const policy = analytics.watchPolicy(lifetime.signal)[Symbol.asyncIterator]()
  const sample = { name: 'session_load_ms' as const, timestamp: 123, value: 12 }
  expect(await policy.next()).toEqual({ value: false, done: false })
  analytics.report(event)
  analytics.reportMetric(sample)
  expect(delivery.record).not.toHaveBeenCalled()
  expect(delivery.metric).not.toHaveBeenCalled()
  const enabled = policy.next()
  await ctx.loader.root.update([{ ...entries[0]!, config: { ...config, enabled: true } }])
  await ctx.loader.await()
  expect(await enabled).toEqual({ value: true, done: false })
  expect(ctx.loader.resolve('insight-analytics').fiber).toBe(fiber)
  analytics.report(event)
  analytics.reportMetric(sample)
  expect(delivery.record).toHaveBeenCalledOnce()
  expect(delivery.metric).toHaveBeenCalledExactlyOnceWith(sample)
  const disabled = policy.next()
  await ctx.loader.root.update(entries)
  await ctx.loader.await()
  expect(await disabled).toEqual({ value: false, done: false })
  analytics.report(event)
  analytics.reportMetric(sample)
  expect(delivery.record).toHaveBeenCalledOnce()
  expect(delivery.metric).toHaveBeenCalledOnce()
  lifetime.abort()
  await policy.return?.()
})

it('assigns distinct IDs to Host events and stops intake on unload', async () => {
  const { ctx, fiber } = await setup({ ...collector, enabled: true, sampleIntervalMillis: 2500 })
  const analytics = ctx.insightAnalytics
  expect(analytics.clientOptions()).toEqual({ sampleIntervalMillis: 2500, fpsThreshold: 30 })
  analytics.track('model_switch', event.attributes, 456)
  analytics.track('model_switch', event.attributes, 457)
  const first = delivery.record.mock.calls[0]?.[0]
  const second = delivery.record.mock.calls[1]?.[0]
  if (first === undefined || second === undefined) throw new Error('Expected two Host events')
  expect(first.timestamp).toBe(456)
  expect(first.id).toMatch(/^[0-9a-f-]{36}$/)
  expect(second.id).not.toBe(first.id)
  await fiber.dispose()
  analytics.track('model_switch', event.attributes)
  expect(delivery.record).toHaveBeenCalledTimes(2)
  expect(delivery.shutdown).toHaveBeenCalledOnce()
})

it('ends policy subscribers when the service is disposed', async () => {
  const { ctx, fiber } = await setup({ ...collector, enabled: true })
  const policy = ctx.insightAnalytics.watchPolicy(new AbortController().signal)[Symbol.asyncIterator]()
  expect(await policy.next()).toEqual({ value: true, done: false })
  const next = policy.next()
  await fiber.dispose()
  expect(await next).toEqual({ value: undefined, done: true })
})

it('admits FPS below the configured threshold and rejects normal windows at Host intake', async () => {
  const { ctx } = await setup({ ...collector, enabled: true, fpsThreshold: 30 })
  for (const value of [60, 30, 20]) ctx.insightAnalytics.reportMetric({ name: 'render_fps_p50', value, timestamp: 123 })
  expect(delivery.metric).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'render_fps_p50', value: 20 }))
})

it.each([
  { endpoint: undefined, authorization: undefined, enabled: false },
  { endpoint: '', authorization: '', enabled: false },
  { endpoint: collector.endpoint, authorization: undefined, enabled: false },
  { endpoint: undefined, authorization: collector.authorization, enabled: false },
  { endpoint: collector.endpoint, authorization: collector.authorization, enabled: true },
])('loads bundle policy with endpoint=$endpoint authorization=$authorization', async ({ endpoint, authorization, enabled }) => {
  const { ctx } = await prepare()
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_OTLP_URL', endpoint)
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_AUTHORIZATION', authorization)
  vi.stubEnv('INSIGHT_DESKTOP_VERSION', 'actual-product-version')
  ctx.baseUrl = 'file:///'
  await ctx.plugin(Loader).await()
  ctx.loader.builtins.analytics = { default: Analytics }
  const rows = loadOverlayPatches('insight-analytics', fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)))
    .flatMap(patch => patch.insert ?? [])
  await ctx.loader.root.update(rows.map(row => ({ ...row, name: 'cordis:analytics' })))
  await ctx.loader.await()
  expect(ctx.insightAnalytics.enabled()).toBe(enabled)
  ctx.insightAnalytics.report(event)
  expect(delivery.record).toHaveBeenCalledTimes(enabled ? 1 : 0)
  if (enabled) expect(delivery.create.mock.calls[0]?.[0].serviceVersion).toBe('profile-version')
})

it('publishes the account preference, revokes pending work and remembers the choice across Host restarts', async () => {
  const { ctx, fiber, home } = await setup({ ...collector, enabled: true })
  const analytics = ctx.insightAnalytics
  const controller = new AbortController()
  const policy = analytics.watchPolicy(controller.signal)[Symbol.asyncIterator]()
  expect(await analytics.getPreference()).toBe(true)
  expect((await policy.next()).value).toBe(true)
  expect(await analytics.setPreference(false)).toBe(false)
  expect((await policy.next()).value).toBe(false)
  expect(delivery.revoke).toHaveBeenCalledOnce()
  analytics.report(event)
  analytics.reportMetric({ name: 'session_load_ms', value: 32, timestamp: 100 })
  expect(delivery.record).not.toHaveBeenCalled()
  expect(delivery.metric).not.toHaveBeenCalled()
  controller.abort()
  await policy.return?.()
  await fiber.dispose()
  await ctx.plugin(Analytics, { ...collector, enabled: true, spoolDirectory: join(home, 'other') })
  expect(await ctx.insightAnalytics.getPreference()).toBe(false)
  expect(ctx.insightAnalytics.enabled()).toBe(false)
  expect(await ctx.insightAnalytics.setPreference(true)).toBe(true)
  ctx.insightAnalytics.report(event)
  expect(delivery.record).toHaveBeenCalledOnce()
})

it('keeps an enabled preference independent of missing deployment credentials and denies non-owners', async () => {
  const { ctx } = await setup()
  const other = ctx.extend({ invocation: { peer: { principal: { kind: 'review-non-owner' } } } as never })
  await expect(other.insightAnalytics.getPreference()).rejects.toThrow('Host owner')
  await expect(other.insightAnalytics.setPreference(false)).rejects.toThrow('Host owner')
  expect(await ctx.insightAnalytics.getPreference()).toBe(true)
  expect(await ctx.insightAnalytics.setPreference(false)).toBe(false)
  expect(await ctx.insightAnalytics.setPreference(true)).toBe(true)
  expect(ctx.insightAnalytics.enabled()).toBe(false)
})

it('pauses collection on malformed storage and permits a retry after recovery', async () => {
  const { ctx, home } = await prepare()
  const file = join(home, 'insight-analytics-preference.json')
  await writeFile(file, '{"enabled":true}')
  await ctx.plugin(Analytics, { ...collector, enabled: true })
  expect(await ctx.insightAnalytics.getPreference()).toBeNull()
  expect(ctx.insightAnalytics.enabled()).toBe(false)
  expect(delivery.record).not.toHaveBeenCalled()
  await writeFile(file, JSON.stringify({ version: 1, mainPid: null, enabled: false, revision: '6e179fa7-d7d1-4c21-8b0e-e45f4ee56d4a' }))
  expect(await ctx.insightAnalytics.getPreference()).toBe(false)
  expect(ctx.insightAnalytics.enabled()).toBe(false)
})

it('keeps both senders disabled if saving an opt-in fails', async () => {
  const { ctx, home } = await setup({ ...collector, enabled: true })
  expect(await ctx.insightAnalytics.setPreference(false)).toBe(false)
  await rm(home, { recursive: true })
  expect(await ctx.insightAnalytics.setPreference(true)).toBeNull()
  expect(await ctx.insightAnalytics.getPreference()).toBe(false)
  expect(ctx.insightAnalytics.enabled()).toBe(false)
})

it('withholds opt-out confirmation until Main releases its active permission', async () => {
  const { ctx, home } = await setup({ ...collector, enabled: true, timeoutMillis: 40 })
  const marker = join(home, `.insight-analytics-preference.json.${process.ppid}.active`)
  await writeFile(marker, '')
  const confirmation = ctx.insightAnalytics.setPreference(false)
  expect(ctx.insightAnalytics.enabled()).toBe(false)
  expect(await ctx.insightAnalytics.setPreference(true)).toBeNull()
  expect(await confirmation).toBeNull()
  expect(ctx.insightAnalytics.enabled()).toBe(false)
  await rm(marker)
  expect(await ctx.insightAnalytics.getPreference()).toBe(false)
})
