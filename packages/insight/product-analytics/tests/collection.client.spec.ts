/** Existing model selection reaches the Insight sender under the live Host policy. */
import { Context, Service } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { ModelDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/src/client/directory.ts'
import { ModelCatalogDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/src/client/catalog.ts'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client'
import type { AccountSummary } from '@insight-ai/desktop-integration/client'
import type { InsightAnalyticsEvent } from '../src/types.ts'
import { afterEach, expect, it, vi } from 'vitest'
import * as Analytics from '../src/client/index.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllGlobals()
})

async function fixture(initial = true, unmount = vi.fn<() => Promise<void>>().mockResolvedValue(undefined), failStart = false) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  const report = vi.fn<(event: InsightAnalyticsEvent) => Promise<void>>().mockResolvedValue(undefined)
  const values = [initial]
  let wake: (() => void) | undefined
  let stopped = false
  let failure: Error | undefined
  let options!: RemoteStreamOptions<boolean>
  const stream = {
    async *[Symbol.asyncIterator]() {
      while (!stopped) {
        if (failure !== undefined) throw failure
        const value = values.shift()
        if (value !== undefined) yield { value, accept() {} }
        else await new Promise<void>((resolve) => { wake = resolve })
      }
    },
    async dispose() { stopped = true; wake?.() },
  }
  class FakeRemote extends Service {
    constructor(child: Context) { super(child, 'remote') }
    $mount() { return Promise.resolve(unmount) }
    $stream(value: RemoteStreamOptions<boolean>) {
      if (failStart) throw new Error('Policy initialization failed')
      options = value; return stream
    }
  }
  await ctx.plugin(FakeRemote)
  const watchPolicy = vi.fn()
  ctx.provide('remote.insightAnalytics', { report, watchPolicy } as never)
  await ctx.plugin(Analytics)
  if ('dshDesktop' in globalThis) await vi.waitFor(() => { expect(ctx.insightAnalytics.enabled).toBe(initial) })
  return { ctx, report, watchPolicy, unmount, options: () => options,
    async fail() { failure = new Error('Policy stream failed'); wake?.(); await vi.waitFor(() => { expect(ctx.insightAnalytics.enabled).toBe(false) }) },
    async policy(value: boolean) {
      values.push(value); wake?.()
      await vi.waitFor(() => { expect(ctx.insightAnalytics.enabled).toBe(value) })
    } }
}

it('uses the existing account summary to add user_id to every Client event', async () => {
  vi.stubGlobal('dshDesktop', {})
  const current = vi.fn(async () => ({ userId: 'account-1', displayName: 'Fixture', maskedPhone: '***' }))
  vi.stubGlobal('insightAccount', { current })
  const { ctx, report } = await fixture()
  ctx.insightAnalytics.track('model_switch', { switch_from: 'a', switch_to: 'b' }, 123)
  ctx.productAnalytics.track('model_switch', { switch_from: 'b', switch_to: 'c' }, 456)
  await vi.waitFor(() => { expect(report).toHaveBeenCalledTimes(2) })
  expect(current).toHaveBeenCalledOnce()
  expect(report.mock.calls.map(([event]) => event)).toMatchObject([
    { timestamp: 123, attributes: { user_id: 'account-1' } },
    { timestamp: 456, attributes: { user_id: 'account-1' } },
  ])
})

it.each([null, { displayName: 'Fixture', maskedPhone: '***' }])('omits user_id when the account summary has none: %j', async (summary) => {
  vi.stubGlobal('dshDesktop', {})
  vi.stubGlobal('insightAccount', { current: async () => summary })
  const { ctx, report } = await fixture()
  ctx.insightAnalytics.track('model_switch', { switch_from: 'a', switch_to: 'b' })
  await vi.waitFor(() => { expect(report).toHaveBeenCalledOnce() })
  expect(report.mock.calls[0]![0].attributes).not.toHaveProperty('user_id')
})

it('still submits an event if reading account information fails', async () => {
  vi.stubGlobal('dshDesktop', {})
  const pending = Promise.withResolvers<AccountSummary | null>()
  vi.stubGlobal('insightAccount', { current: () => pending.promise })
  const { ctx, report } = await fixture()
  const warn = vi.spyOn(ctx.logger, 'warn')
  cleanups.push(async () => { warn.mockRestore() })
  ctx.insightAnalytics.track('model_switch', { switch_from: 'a', switch_to: 'b' })
  pending.reject(new Error('private-account-diagnostic'))
  await vi.waitFor(() => { expect(report).toHaveBeenCalledOnce() })
  expect(report.mock.calls[0]![0].attributes).not.toHaveProperty('user_id')
  expect(warn).toHaveBeenCalledExactlyOnceWith('Insight analytics could not read account information; user_id is unavailable')
})

it('does not submit a pending event after the Client plugin unloads', async () => {
  vi.stubGlobal('dshDesktop', {})
  const pending = Promise.withResolvers<AccountSummary | null>()
  vi.stubGlobal('insightAccount', { current: () => pending.promise })
  const { ctx, report } = await fixture()
  ctx.insightAnalytics.track('model_switch', { switch_from: 'a', switch_to: 'b' })
  await ctx.fiber.dispose()
  const consumed = Promise.withResolvers<undefined>()
  pending.resolve({ get userId() { consumed.resolve(undefined); return 'account-1' }, displayName: 'Fixture', maskedPhone: '***' })
  await consumed.promise
  expect(report).not.toHaveBeenCalled()
})

it('forwards one successful model switch from the existing model directory', async () => {
  vi.stubGlobal('dshDesktop', {})
  const { ctx, report } = await fixture()
  const catalog = new ModelCatalogDirectory(ctx)
  catalog.store.set({ status: 'ready', error: null, value: {
    default: { provider: 'test', model: 'first' }, routableProviders: ['test'], failures: [],
    groups: [{ id: 'test', name: 'Test', models: [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }] }],
  } })
  const projected = createSnapshotStore<ModelSelectionProjection>({ lastUsed: null, next: { provider: 'test', model: 'first' } })
  const selectModel = vi.fn().mockResolvedValue({ ok: true, value: undefined })
  const directory = new ModelDirectory({ selectModel }, 'test-session' as SessionId, () => true, catalog, projected,
    () => false, (name, attributes) => ctx.get('productAnalytics')?.track(name, attributes))
  cleanups.push(async () => { directory.dispose() })
  await expect(directory.select({ provider: 'test', model: 'second' })).resolves.toEqual({ ok: true, value: undefined })
  expect(report).toHaveBeenCalledExactlyOnceWith({
    eventName: 'model_switch', id: expect.any(String) as string, timestamp: expect.any(Number) as number,
    attributes: { session_id: 'test-session', switch_from: 'test/first', switch_to: 'test/second' },
  })
  selectModel.mockResolvedValueOnce({ ok: false, error: { code: 'unavailable', message: 'Unavailable' } })
  await directory.select({ provider: 'test', model: 'first' })
  expect(report).toHaveBeenCalledTimes(1)
})

it('shares the policy across public and compatibility services and retains occurrence time', async () => {
  vi.stubGlobal('dshDesktop', {})
  const b = await fixture(false)
  b.ctx.productAnalytics.track('model_switch', { switch_from: 'a', switch_to: 'b' })
  expect(b.report).not.toHaveBeenCalled()
  await b.policy(true)
  b.ctx.insightAnalytics.track('model_switch', { switch_from: 'a', switch_to: 'b' }, 123)
  expect(b.report).toHaveBeenCalledWith(expect.objectContaining({ timestamp: 123 }))
  b.ctx.productAnalytics.track('send_button_click', { is_new_session: true, run_mode: 'default', msg_type: 'default' })
  expect(b.report).toHaveBeenCalledOnce()
  b.options().carrierFailed?.(new Error('offline'))
  expect(b.ctx.productAnalytics.enabled).toBe(false)
  b.ctx.insightAnalytics.track('model_switch', { switch_from: 'b', switch_to: 'c' })
  expect(b.report).toHaveBeenCalledOnce()
  await b.policy(true)
  await b.ctx.fiber.dispose()
  expect(b.ctx.get('productAnalytics')).toBeUndefined()
  expect(b.ctx.get('insightAnalytics')).toBeUndefined()
})

it('never collects in an ordinary browser and isolates RPC failures', async () => {
  const browser = await fixture()
  browser.ctx.insightAnalytics.track('model_switch', { switch_from: 'a', switch_to: 'b' })
  expect(browser.report).not.toHaveBeenCalled()
  vi.stubGlobal('dshDesktop', {})
  const desktop = await fixture()
  desktop.report.mockImplementationOnce(() => { throw new Error('offline') })
  expect(() => { desktop.ctx.insightAnalytics.track('model_switch', { switch_from: 'a', switch_to: 'b' }) }).not.toThrow()
  desktop.report.mockRejectedValueOnce(new Error('offline'))
  desktop.ctx.insightAnalytics.track('model_switch', { switch_from: 'b', switch_to: 'c' })
  await Promise.resolve()
  expect(desktop.report).toHaveBeenCalledTimes(2)
})

it('submits from a consuming plugin without exposing the Remote namespace to it', async () => {
  vi.stubGlobal('dshDesktop', {})
  const { ctx, report } = await fixture()
  await ctx.plugin({
    inject: ['insightAnalytics'],
    apply(consumer: Context) {
      consumer.insightAnalytics.track('model_switch', { switch_from: 'a', switch_to: 'b' })
    },
  })
  expect(report).toHaveBeenCalledOnce()
})

it('opens the policy through its Remote and stops collection if the stream terminates', async () => {
  vi.stubGlobal('dshDesktop', {})
  const b = await fixture()
  const signal = new AbortController().signal
  b.options().open(signal)
  expect(b.watchPolicy).toHaveBeenCalledExactlyOnceWith(signal)
  expect(b.options().ended(true).message).toContain('policy stream ended')
  await b.fail()
  expect(b.ctx.productAnalytics.enabled).toBe(false)
  await b.ctx.fiber.dispose()
  expect(b.unmount).toHaveBeenCalledOnce()
})

it('unmounts the Remote if browser service startup fails', async () => {
  vi.stubGlobal('dshDesktop', {})
  const unmount = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  await expect(fixture(true, unmount, true)).rejects.toThrow('Policy initialization failed')
  expect(unmount).toHaveBeenCalledOnce()
})
