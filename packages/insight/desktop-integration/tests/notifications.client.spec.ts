// @vitest-environment jsdom
/** Desktop notifications follow answerable approvals and the selected session. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { installNotifications } from '../src/client/notifications.ts'

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.unstubAllGlobals()
})

async function setup(phase = 'ready') {
  const update = vi.fn(async () => {})
  let activate: (id: string) => void = () => {}
  const unsubscribe = vi.fn()
  vi.stubGlobal('dshDesktop', { notifications: {
    update,
    onActivate(listener: (id: string) => void) {
      activate = listener
      return unsubscribe
    },
  } })
  const ctx = new Context()
  contexts.push(ctx)
  let changed = (): void => {}
  let listed = (): void => {}
  const row = (id: string, mainView: number) => ({ id, retainedBy: { mainView } })
  let list = { phase, byId: { a: row('a', 1), b: row('b', 0) } }
  const pending = new Map<string, object>()
  const openSession = vi.fn((id: string) => {
    list = { phase: 'ready', byId: { a: row('a', Number(id === 'a')), b: row('b', Number(id === 'b')) } }
    listed()
  })
  ctx.provide('sessions', { list: {
    getSnapshot: () => list,
    subscribe: (fn: () => void) => { listed = fn; return () => {} },
  } } as never)
  ctx.provide('uiSession', { pendingInteractions: {
    getSnapshot: () => pending,
    subscribe: (fn: () => void) => { changed = fn; return () => {} },
  } } as never)
  ctx.provide('uiWorkspace', { openSession } as never)
  await ctx.plugin({ apply: installNotifications }).await()
  const ready = (): void => {
    list = { ...list, phase: 'ready' }
    listed()
  }
  return { ctx, update, activate, openSession, pending, changed, ready, unsubscribe }
}

it('synchronizes only answerable approvals and withdraws them on settlement', async () => {
  const { update, pending, changed } = await setup()
  const question = { kind: 'question', key: '2', questions: [], getSnapshot: () => ({ closed: false }) }
  pending.set('a', { kind: 'approval', sessionId: 'a', key: '1', answerable: true })
  pending.set('b', { ...question, sessionId: 'b' })
  pending.set('c', { ...question, sessionId: 'c', questions: [{ intent: { kind: 'approval' } }] })
  pending.set('d', { ...question, sessionId: 'd', kind: 'plan-review', callId: 'plan' })
  pending.set('e', { ...question, sessionId: 'e', kind: 'plan-review', review: {} })
  pending.set('f', { kind: 'approval', sessionId: 'f', key: '3', answerable: false })
  changed()
  changed()
  expect(update).toHaveBeenCalledTimes(2)
  expect(update).toHaveBeenLastCalledWith({ current: 'a', approvals: [
    { sessionId: 'a', key: '1', kind: 'approval' },
    { sessionId: 'c', key: '2', kind: 'approval' },
    { sessionId: 'd', key: 'plan', kind: 'plan-review' },
  ] })
  pending.clear()
  changed()
  expect(update).toHaveBeenLastCalledWith({ current: 'a', approvals: [] })
})

it('waits for a ready list, retains a synchronous navigation and ignores deleted sessions', async () => {
  const { ctx, update, activate, openSession, ready, unsubscribe } = await setup('loading')
  activate('b')
  expect(openSession).not.toHaveBeenCalled()
  ready()
  activate('missing')
  expect(openSession.mock.calls).toEqual([['b']])
  expect(update).toHaveBeenLastCalledWith({ current: 'b', approvals: [] })
  await ctx.fiber.dispose()
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(update).toHaveBeenLastCalledWith(null)
})
