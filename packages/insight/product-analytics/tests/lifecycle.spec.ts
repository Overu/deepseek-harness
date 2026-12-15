/** Provider teardown retains the sender through capture completion. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { expect, it, vi } from 'vitest'
import Analytics from '../src/index.ts'
import { InsightDelivery } from '../src/delivery.ts'
import type { InsightLogInput } from '../src/telemetry-types.ts'

it('closes capture before its sender after provider withdrawal', async () => {
  const home = await mkdtemp(join(tmpdir(), 'insight-lifecycle-'))
  const ctx = new Context()
  const order: string[] = []
  let senderClosed = false
  const sender = {
    enabled: () => !senderClosed,
    userId: () => 'fixture-user',
    record(record: InsightLogInput): void {
      if (senderClosed) throw new Error('Sender was closed before capture completed')
      order.push(record.eventName)
    },
    metric: () => {}, readRecords: async () => [],
    shutdown: vi.fn(async () => { senderClosed = true; order.push('sender/closed') }),
  }
  const factory = vi.spyOn(InsightDelivery, 'create').mockResolvedValue(sender as never)
  vi.stubEnv('DSH_HOME', home)
  ctx.provide('insightAccount', { getProfile: async () => ({ userId: 'fixture-user', environment: 'test', productVersion: '1', platform: process.platform }) })
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    const session = await createLiveSession(ctx, { id: SessionId('lifecycle-session'), meta: {} })
    session.append('turn/start', { turn: 1 })
    ctx.provide('agents', { list: () => [{ session }], currentInitiator: () => undefined } as never)
    const workspace = await ctx.plugin({ name: 'lifecycle-workspace', apply(scope: Context) {
      scope.provide('workspaceRegistry', { archivedSessionIds: [] } as never)
    } })
    const analytics = await ctx.plugin(Analytics, {
      enabled: true, endpoint: 'http://localhost/v1/logs', authorization: 'Basic fixture', serviceVersion: '1',
      spoolDirectory: join(home, 'spool'),
    })
    await vi.waitFor(() => { expect(order).toContain('insight.runtime/started') })
    await workspace.dispose()
    await analytics.dispose()
    expect(order).toContain('insight.runtime/ended')
    expect(order.indexOf('insight.runtime/ended')).toBeLessThan(order.indexOf('sender/closed'))
    expect(sender.shutdown).toHaveBeenCalledOnce()
  } finally {
    await ctx.fiber.dispose()
    factory.mockRestore()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})

it('rejects non-owner history callers before reading account Session contents', async () => {
  const home = await mkdtemp(join(tmpdir(), 'insight-history-owner-'))
  const ctx = new Context()
  const listSessions = vi.fn(async () => [])
  const factory = vi.spyOn(InsightDelivery, 'create').mockResolvedValue({
    record: () => {}, metric: () => {}, readRecords: async () => [], shutdown: async () => {},
  } as never)
  vi.stubEnv('DSH_HOME', home)
  ctx.provide('insightAccount', { getProfile: async () => ({ userId: 'fixture-user', environment: 'test', productVersion: '1', platform: process.platform }) })
  try {
    ctx.provide('sessionQuery', { listSessions } as never)
    await ctx.plugin(Analytics, {
      enabled: true, endpoint: 'http://localhost/v1/logs', authorization: 'Basic fixture', serviceVersion: '1',
      spoolDirectory: join(home, 'spool'),
    })
    const owner = ctx.extend({ invocation: { peer: { principal: { kind: 'owner' } } } as never })
    await vi.waitFor(async () => { expect((await owner.insightAnalytics.recentSessions(0)).items).toEqual([]) })
    const beforeDeniedCalls = listSessions.mock.calls.length
    const other = ctx.extend({ invocation: { peer: { principal: { kind: 'review-non-owner' } } } as never })
    await expect(other.insightAnalytics.recentSessions(0)).rejects.toThrow('Host owner')
    await expect(other.insightAnalytics.sessionPage('s', 'raw')).rejects.toThrow('Host owner')
    await expect(other.insightAnalytics.sessionErrors('s')).rejects.toThrow('Host owner')
    expect(listSessions).toHaveBeenCalledTimes(beforeDeniedCalls)
  } finally {
    await ctx.fiber.dispose()
    factory.mockRestore()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
