// @vitest-environment jsdom
/** Replayed rejected calls retain their diagnostic after the upstream error-code change. */
import { Context } from '@deepseek-ai/cordis'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { ConversationNodeDefinitionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(context => context.fiber.dispose())) })

async function definition(): Promise<ConversationNodeDefinitionInput> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SlotRegistry).await()
  const register = vi.fn<(definition: ConversationNodeDefinitionInput) => () => void>(() => () => {})
  ctx.provide('uiConversation', { events: { register } } as never)
  ctx.provide('locale', { resolveText: (text: { zh: string }) => text.zh } as never)
  await ctx.plugin({ inject: [...inject], apply }).await()
  const value = register.mock.calls.find(([entry]) => entry.kind === 'insight-trajectory-rejected-tool-call')?.[0]
  if (value === undefined) throw new Error('rejected call definition not registered')
  return value
}

const attempt = (code: string, args = '{invalid') => ({
  type: 'assistant/attempt', seq: 1, time: 1, data: { turn: 1, step: 1, stream: [
    { type: 'tool-call-chunks', time0: 0, index: 0, id: 'call-1', name: 'canvas_run', dt: [0], args: [args] },
    { type: 'chunk', time: 1, chunk: { type: 'finish', reason: { kind: 'error', failure: { code, message: 'invalid' } } } },
  ] },
})
const ending = (code: string) => ({ type: 'turn/end', seq: 2, time: 2,
  data: { turn: 1, reason: { kind: 'error', error: { code, message: 'invalid' } } } })

describe('rejected tool call trajectory', () => {
  it.each(['INVALID_TOOL_ARGUMENTS', 'MALFORMED_RESPONSE'])('renders %s attempts without exposing the arguments', async (code) => {
    const entry = await definition()
    if (typeof entry.match !== 'function' || entry.buildViewNode === undefined) throw new Error('invalid definition')
    const first = attempt(code)
    const end = ending(code)
    expect(entry.match(first as never)).toEqual({ id: '1', role: 'start' })
    expect(entry.match(end as never)).toEqual({ id: '1', role: 'update' })
    const view = entry.buildViewNode({ key: 'test', id: '1', kind: entry.kind, state: null,
      start: undefined, matches: [
        { event: first, role: 'start', location: { kind: 'session' } },
        { event: end, role: 'update', location: { kind: 'session' } },
      ] } as never)
    expect(view).toMatchObject({ data: { node: { blocks: [{ kind: 'text', text: 'canvas_run · 参数解析失败，未执行' }] } } })
    expect(JSON.stringify(view)).not.toContain('{invalid')
  })

  it('does not mislabel an unrelated malformed provider response', async () => {
    const entry = await definition()
    if (entry.buildViewNode === undefined) throw new Error('invalid definition')
    const view = entry.buildViewNode({ key: 'test', id: '1', kind: entry.kind, state: null, start: undefined,
      matches: [
        { event: attempt('MALFORMED_RESPONSE', '{}'), role: 'start', location: { kind: 'session' } },
        { event: ending('MALFORMED_RESPONSE'), role: 'update', location: { kind: 'session' } },
      ] } as never)
    expect(view).toBeNull()
  })
})
