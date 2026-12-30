// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { createCanvasRunTracker } from '../src/canvas-run-tracker'
import { createGeneration } from '../src/collaboration/generation'
import { initialState } from '../src/collaboration/model'
import { CanvasRuns, type RunQuote } from '../src/collaboration/runs'
import type { CanvasNode, CanvasSnapshot } from '../src/collaboration/protocol'

const node = (id: string, type: string, parentId?: string, data: CanvasNode['data'] = {}): CanvasNode => ({
  id, type, position: { x: 0, y: 0 }, data, ...(parentId ? { parentId } : {}),
})
const quote: RunQuote = { original_points: 7, discounted_points: 5, discount_applied: true, canvas_version: '8',
  billing_account_id: '9', pricing_version: 'p', can_submit: true }
const identity = { sessionId: 's', sessionEpoch: '1', connectionId: 'c' }
const snapshot: CanvasSnapshot = { canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: 'canvas',
  collaborationMode: 'COLLAB', collaborationVersion: '8', writeProtocol: 'COLLAB', permissions: { canRead: true, canEdit: true, canExecute: true },
  nodeRevisions: {}, edgeRevisions: {}, graph: { nodes: [
    node('g', 'group'), node('nested', 'group', 'g'), node('a', 'text', 'nested', { params: { model: 'm' } }),
    node('b', 'image', 'g', { params: { model: 'm' } }), node('input', 'image', undefined, { type: 'upload' }),
    node('upload', 'image', 'g', { type: 'upload', params: { model: 'm' } }), node('empty', 'text', 'g', { params: {} }),
  ], edges: [{ id: 'e', source: 'input', target: 'b' }] } }
function fixture(effectiveNodeIds?: string[]) {
  let finished = false
  let finishStatus = 'SUCCESS'
  const state = { ...initialState(), snapshot: structuredClone(snapshot), session: identity, sync: 'ready' as const, edit: 'active' as const }
  const request = vi.fn(async (path: string, body?: object) => {
    if (path.endsWith('&quote=true')) return quote
    if (path.includes('/workflow/invoke?')) {
      const value = body as { commandId: string; groupId?: string }
      return { commandId: value.commandId, ...(value.groupId ? { groupId: value.groupId } : {}), ...(effectiveNodeIds ? { effectiveNodeIds } : {}), taskId: '10', actorUserId: '2', accountId: '9', pricingVersion: 'p', status: 'ACCEPTED' }
    }
    if (path.includes('getTask')) return { taskId: '10', actorUserId: '2', canvasId: '1', accountId: '9', status: finished ? finishStatus : 'RUNNING', billingStatus: finished ? 'SETTLED' : 'RESERVED', dispatchStatus: 'SENT' }
    throw new Error('unexpected request')
  })
  const api = new CanvasRuns('1', '2', 'test', localStorage, request)
  const reserve = vi.fn(async (_ids: string[], _session: typeof identity, check: () => void) => {
    check()
    return { verify() {}, release: vi.fn(async () => {}) }
  })
  const runtime = { state: () => state, viewStamp: () => 1, active: () => true, canEdit: () => true, connected: () => true,
    exclusive: async <T>(action: () => Promise<T>) => action(),
    editor: async () => identity,
    reserve,
    balance() {},
    refresh: async () => {},
    notify() {}, onError() {}, tracker: createCanvasRunTracker('1') }
  const service = createGeneration(api, localStorage, 'test:workflow:', runtime)
  return { state, request, reserve, service, view: service.forView(() => {})!, finish: (status = 'SUCCESS') => { finishStatus = status; finished = true } }
}
beforeEach(() => localStorage.clear())

it('quotes and submits a group using total strategy while reserving its real generation descendants', async () => {
  const f = fixture()
  const quoted = await f.view.quote(['g'], { strategy: 'total', groupId: 'g' })
  expect(f.request).toHaveBeenCalledWith(expect.stringContaining('quote=true'), { expectedCanvasVersion: '8', targetNodeIds: ['g'], executeStrategy: 'total' })
  await f.view.submit(['g'], quoted)
  expect(f.reserve.mock.calls[0][0]).toEqual(['g', 'nested', 'a', 'b'])
  expect(f.request.mock.calls[1][1]).toMatchObject({ targetNodeIds: ['g'], executeStrategy: 'total', groupId: 'g', maxPoints: 5 })
  expect(f.service.displays()[0].nodeIds).toEqual(['a', 'b'])
  const restored = fixture()
  restored.service.restore()
  expect(restored.service.displays()[0]).toMatchObject({ nodeIds: ['a', 'b'], taskId: '10', phase: 'accepted' })
})

it('quotes multiple selected nodes with total strategy and binds the confirmation to the same selection', async () => {
  const f = fixture()
  const quoted = await f.view.quote(['a', 'b'], { strategy: 'total' })
  await expect(f.view.submit(['a'], quoted)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  await f.view.submit(['a', 'b'], quoted)
  expect(f.request.mock.calls[1][1]).toMatchObject({ targetNodeIds: ['a', 'b'], executeStrategy: 'total', maxPoints: 5 })
})

it.each(['a', 'nested', 'input', 'g'])('blocks a foreign lock in selected group or input at %s', async (id) => {
  const f = fixture()
  f.state.leases[id] = { nodeId: id, holderSessionId: 'other', holderUserId: '3', lockEpoch: '1', expiresAt: 'later' }
  await expect(f.view.quote(['g'], { strategy: 'total', groupId: 'g' })).rejects.toMatchObject({ code: 'NODE_LOCKED' })
  expect(f.request).not.toHaveBeenCalled()
})

it('rejects a forged or expired group confirmation without submitting', async () => {
  const f = fixture()
  await expect(f.view.quote(['g'], { strategy: 'total', groupId: 'nested' })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  const quoted = await f.view.quote(['g'], { strategy: 'total', groupId: 'g' })
  f.service.invalidate()
  await expect(f.view.submit(['g'], quoted)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  expect(f.request).toHaveBeenCalledTimes(1)
})

it('requires the group identity and refuses groups which hide execution', async () => {
  const f = fixture()
  await expect(f.view.quote(['g'], { strategy: 'total' })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  f.state.snapshot!.graph.nodes[0].showRunButton = false
  await expect(f.view.quote(['g'], { strategy: 'total', groupId: 'g' })).rejects.toMatchObject({ code: 'UNSUPPORTED_NODE' })
  expect(f.request).not.toHaveBeenCalled()
})


it('uses the server effective nodes for tracking and settles when excluded nodes never write back', async () => {
  const f = fixture(['a'])
  const quoted = await f.view.quote(['g'], { strategy: 'total', groupId: 'g' })
  await f.view.submit(['g'], quoted)
  expect(f.service.displays()[0]).toMatchObject({ nodeIds: ['a'], groupId: 'g', phase: 'accepted', message: expect.stringContaining('不同') })
  f.state.snapshot!.graph.nodes.find(node => node.id === 'a')!.data.taskInfo = { taskId: '10', status: 'success' }
  f.finish()
  await f.view.refresh()
  expect(f.service.displays()[0]).toMatchObject({ nodeIds: ['a'], phase: 'succeeded', message: expect.stringContaining('不同') })
  expect(localStorage.getItem('test:workflow:' + (f.request.mock.calls[1][1] as { commandId: string }).commandId)).toBeNull()
})


it.each(['skipped', 'blocked', 'interrupted', 'FAILED'])('settles a partial workflow when a node finishes as %s', async (status) => {
  const f = fixture(['a', 'b'])
  const quoted = await f.view.quote(['g'], { strategy: 'total', groupId: 'g' })
  await f.view.submit(['g'], quoted)
  f.state.snapshot!.graph.nodes.find(node => node.id === 'a')!.data.taskInfo = { taskId: '10', status: 'success' }
  f.state.snapshot!.graph.nodes.find(node => node.id === 'b')!.data.taskInfo = { taskId: '10', status }
  f.finish('PARTIAL_SUCCESS')
  await f.view.refresh()
  expect(f.service.displays()[0]).toMatchObject({ nodeIds: ['a', 'b'], groupId: 'g', phase: 'partial' })
})

it('estimates a locked node without granting permission to submit the displayed quote', async () => {
  const f = fixture()
  f.state.leases.a = { nodeId: 'a', holderSessionId: 'other', holderUserId: '3', lockEpoch: '1', expiresAt: 'later' }
  const displayed = await f.view.estimate('a')
  expect(displayed.discounted_points).toBe(5)
  expect(f.request).toHaveBeenCalledWith(expect.stringContaining('quote=true'), { expectedCanvasVersion: '8', targetNodeIds: ['a'], executeStrategy: 'single' })
  await expect(f.view.submit(['a'], displayed)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  await expect(f.view.quote(['a'])).rejects.toMatchObject({ code: 'NODE_LOCKED' })
  expect(f.reserve).not.toHaveBeenCalled()
})

it('rejects an estimate when the confirmed version changes before the response', async () => {
  const f = fixture()
  let finish!: (value: RunQuote) => void
  f.request.mockImplementationOnce(() => new Promise<RunQuote>((resolve) => { finish = resolve }))
  const pending = f.view.estimate('a')
  f.state.snapshot!.collaborationVersion = '9'
  finish(quote)
  await expect(pending).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
})
