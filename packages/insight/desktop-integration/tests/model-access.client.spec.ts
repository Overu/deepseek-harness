// @vitest-environment jsdom
/** Session-local composer behavior when the account model catalog changes. */
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ComposerBlock } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installModelAccess } from '../src/client/model-access.ts'
import { deniedModel } from '../src/client/locales.ts'

function selection(model: string, routable: boolean | null, status = 'ready', provider = 'yinsai-gateway') {
  return { current: { provider, model }, routable, status }
}

function view(id: string, draft = '') {
  const input = { state: createSnapshotStore({ draft, attachmentIds: [] }), notify: vi.fn() }
  return {
    id, binding: { sessionId: id, ctx: { input } }, input,
    store: createSnapshotStore(selection('deepseek-flash', true)),
    block: createSnapshotStore<ComposerBlock | undefined>(undefined),
  }
}

type Reply = { ok: boolean; value?: string }

async function setup(conversations: Record<string, number> = { main: 1, side: 1 }) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const main = view('main', 'draft to keep')
  const side = view('side')
  const views: Record<string, ReturnType<typeof view>> = { main, side }
  const list = createSnapshotStore({ byId: views })
  const call = vi.fn((_channel: string, _method: string, _model: string, _signal: AbortSignal): Promise<Reply> =>
    Promise.resolve({ ok: true, value: 'denied' }))
  ctx.provide('sessions', {
    list, binding: (id: string) => views[id]?.binding,
    retainInfo: (id: string) => ({ getSnapshot: () => ({ retainedFacets: { conversation: conversations[id] } }) }),
  } as never)
  ctx.provide('conversation', {
    blocks: {
      storeFor: (id: string) => views[id]!.block,
      set: (id: string, value: ComposerBlock | undefined) => views[id]!.block.set(value),
    },
    input: { for: (scope: { input: unknown }) => scope.input },
  } as never)
  ctx.provide('modelDirectories', { directoryFor: (id: string) => views[id] } as never)
  ctx.provide('locale', { resolveText: (text: typeof deniedModel) => text.zh } as never)
  ctx.provide('connection', { rpc: { call } } as never)
  const plugin = ctx.plugin({ apply: installModelAccess })
  await plugin.await()
  return { main, side, list, call, plugin }
}

it('follows conversation retains when a catalogued Session moves between the main view and sidebar', async () => {
  const counts = { main: 0, side: 0 }
  const { main, list, call } = await setup(counts)
  const retain = (count: number): void => {
    counts.main = count
    list.set({ byId: { ...list.getSnapshot().byId } })
  }
  main.store.set(selection('astra', false))
  expect(call).not.toHaveBeenCalled()
  retain(1)
  await vi.waitFor(() => expect(main.block.getSnapshot()?.reason).toBe(deniedModel.zh))
  retain(2)
  retain(1)
  expect(call).toHaveBeenCalledTimes(1)
  expect(main.block.getSnapshot()?.reason).toBe(deniedModel.zh)
  retain(0)
  expect(main.block.getSnapshot()).toBeUndefined()
  retain(1)
  await vi.waitFor(() => expect(main.block.getSnapshot()?.reason).toBe(deniedModel.zh))
  expect(call).toHaveBeenCalledTimes(2)
})

it('blocks only a confirmed denial, preserves the draft and clears the block on reauthorization or selection', async () => {
  const { main, side, call } = await setup()
  main.store.set(selection('astra', null, 'loading'))
  side.store.set(selection('other', false, 'ready', 'unmanaged'))
  expect(call).not.toHaveBeenCalled()
  main.store.set(selection('astra', false))
  await vi.waitFor(() => expect(main.block.getSnapshot()?.reason).toBe(deniedModel.zh))
  expect(call).toHaveBeenCalledExactlyOnceWith('/insight-models', 'access', 'astra', expect.any(AbortSignal))
  expect(main.input.notify).toHaveBeenCalledExactlyOnceWith('error', deniedModel.zh)
  expect(side.block.getSnapshot()).toBeUndefined()
  main.store.set(selection('astra', false))
  expect(call).toHaveBeenCalledTimes(1)
  main.store.set(selection('astra', true))
  expect(main.block.getSnapshot()).toBeUndefined()
  main.store.set(selection('astra', false))
  await vi.waitFor(() => expect(main.block.getSnapshot()?.reason).toBe(deniedModel.zh))
  main.store.set(selection('deepseek-flash', true))
  expect(main.block.getSnapshot()).toBeUndefined()
  expect(main.input.state.getSnapshot().draft).toBe('draft to keep')
})

it('never mistakes aliases, unknown responses or a failed check for a denial', async () => {
  const { main, call } = await setup()
  call.mockResolvedValueOnce({ ok: true, value: 'allowed' })
    .mockResolvedValueOnce({ ok: true, value: 'unknown' })
    .mockResolvedValueOnce({ ok: false, value: 'denied' })
    .mockRejectedValueOnce(new Error('disconnected'))
  for (const id of ['alias', 'unconfigured', 'error', 'offline']) {
    main.store.set(selection(id, false))
    await Promise.resolve()
    expect(main.block.getSnapshot()).toBeUndefined()
  }
  expect(call).toHaveBeenCalledTimes(4)
  expect(main.input.notify).not.toHaveBeenCalled()
})

it('respects an existing block and releases only its own block on plugin removal', async () => {
  const { main, side, plugin } = await setup()
  const other = { reason: 'read only' }
  main.block.set(other)
  main.store.set(selection('astra', false))
  side.store.set(selection('astra', false))
  await vi.waitFor(() => expect(side.block.getSnapshot()?.reason).toBe(deniedModel.zh))
  expect(main.block.getSnapshot()).toBe(other)
  main.block.set(undefined)
  expect(main.block.getSnapshot()?.reason).toBe(deniedModel.zh)
  side.block.set(other)
  await plugin.dispose()
  expect(main.block.getSnapshot()).toBeUndefined()
  expect(side.block.getSnapshot()).toBe(other)
})

it('ignores late denials after switching models and closing the other view', async () => {
  const { main, side, list, call } = await setup()
  const delayed = Promise.withResolvers<Reply>()
  call.mockReturnValue(delayed.promise)
  main.store.set(selection('astra', false))
  side.store.set(selection('astra', false))
  main.store.set(selection('deepseek-flash', true))
  list.set({ byId: { main } })
  delayed.resolve({ ok: true, value: 'denied' })
  await delayed.promise
  expect(call.mock.calls.map(args => args[3].aborted)).toEqual([true, true])
  expect(main.block.getSnapshot()).toBeUndefined()
  expect(side.block.getSnapshot()).toBeUndefined()
  expect(main.input.notify).not.toHaveBeenCalled()
})
