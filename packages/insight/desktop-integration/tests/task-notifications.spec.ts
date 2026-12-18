import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installNotificationTransport } from '../src/host/notifications.ts'
import { installTaskNotifications } from '../src/host/task-notifications.ts'

const contexts: Context[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

function setup(origin?: 'subagent') {
  const ctx = new Context()
  contexts.push(ctx)
  const sent = vi.fn()
  vi.stubGlobal('process', { ...process, connected: true, send: sent })
  installNotificationTransport(ctx)
  installTaskNotifications(ctx)
  const session = { id: SessionId('session'), header: { origin } } as Session
  const agent = { session } as Agent
  const event = (type: string, data: object) => { ctx.emit('session/event', session, { type, data } as SessionEvent) }
  const idle = () => { ctx.emit('agent/status', { agent, status: 'idle' }) }
  return { ctx, sent, session, agent, event, idle }
}

it('forwards another Host plugin’s session and display text without task metadata', async () => {
  const { ctx, sent } = setup()
  const notice = { sessionId: SessionId('export'), title: '导出完成', body: '打开会话查看文件' }
  await ctx.plugin((plugin) => { plugin.emit('insight/notification', notice) }).await()
  expect(sent).toHaveBeenCalledOnce()
  expect(sent.mock.calls[0]?.[0]).toEqual({ kind: 'insight-notification', ...notice })
})

describe('desktop task notifications', () => {
  it('publishes the last completed turn once when the agent becomes idle', () => {
    const { sent, event, idle } = setup()
    event('turn/start', { turn: 1 })
    event('step/start', { turn: 1, step: 1 })
    event('turn/end', { turn: 1, reason: { kind: 'completed' } })
    event('turn/start', { turn: 2 })
    event('step/start', { turn: 2, step: 1 })
    event('turn/end', { turn: 2, reason: { kind: 'completed' } })
    expect(sent).not.toHaveBeenCalled()
    idle()
    idle()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(sent.mock.calls[0]?.[0]).toEqual({
      kind: 'insight-notification', sessionId: 'session', title: '任务已完成', body: '点击打开对应会话',
    })
  })

  it('sends errors immediately and ignores cancellation and turns without a step', () => {
    const { sent, event, idle } = setup()
    event('turn/end', { turn: 1, reason: { kind: 'error' } })
    idle()
    event('turn/start', { turn: 2 })
    event('turn/end', { turn: 2, reason: { kind: 'completed' } })
    idle()
    event('step/start', { turn: 3, step: 1 })
    event('turn/end', { turn: 3, reason: { kind: 'aborted' } })
    idle()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(sent.mock.calls[0]?.[0]).toEqual({
      kind: 'insight-notification', sessionId: 'session', title: '任务执行失败', body: '点击打开对应会话',
    })
  })

  it('does not notify for subagents or after plugin disposal', async () => {
    const subagent = setup('subagent')
    subagent.event('turn/end', { turn: 1, reason: { kind: 'error' } })
    expect(subagent.sent).not.toHaveBeenCalled()
    const { ctx, sent, event, idle } = setup()
    event('step/start', { turn: 1, step: 1 })
    event('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await ctx.fiber.dispose()
    idle()
    expect(sent).not.toHaveBeenCalled()
  })
})
