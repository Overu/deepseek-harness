// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { createCanvasRunTracker } from '../src/canvas-run-tracker'
import { createGeneration } from '../src/collaboration/generation'
import { initialState } from '../src/collaboration/model'
import { CanvasRuns } from '../src/collaboration/runs'
import { planSeedanceFormal, readSharedSeedanceDraft, type FormalAction } from '../src/collaboration/seedanceFormal'
import type { CanvasSnapshot } from '../src/collaboration/protocol'
import type { ModelCatalog } from '../src/collaboration/nativeMedia'

const catalog = { modelsMap: { video: [{ value: 'text_to_video', params: [{ value: 'model', params: [
  { field: 'resolution', formal_choices: [{ value: '1080p', label: '1080P' }] },
] }] }] }, modelNodePermission: null } as ModelCatalog
const identity = { sessionId: 's', sessionEpoch: '1', connectionId: 'c' }
const source = { id: 'source', type: 'video', position: { x: 0, y: 0 }, data: { title: '视频1', value: 'https://example.test/draft.mp4',
  seedanceDraft: { resultUrl: 'https://example.test/draft.mp4', expiresAt: 4102444800000, model: 'model', inputMode: 'text_to_video' } } }
const snapshot: CanvasSnapshot = { canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: 'canvas',
  collaborationMode: 'COLLAB', collaborationVersion: '8', writeProtocol: 'COLLAB', permissions: { canRead: true, canEdit: true, canExecute: true },
  nodeRevisions: { source: '1' }, edgeRevisions: {}, graph: { nodes: [source], edges: [] } }
const action: FormalAction = { type: 'createFormal', sourceId: 'source', nodeId: 'child', edgeId: 'edge', resolution: '1080p' }
function fixture() {
  const state = { ...initialState(), snapshot: structuredClone(snapshot), session: identity, sync: 'ready' as const, edit: 'active' as const, selectedNodeId: 'source',
    ownedLeases: { source: { nodeId: 'source', token: 'token', holderSessionId: 's', lockEpoch: '1', expiresAt: 'later' } } }
  let finalPrice = 5
  const request = vi.fn(async (path: string, body?: object) => {
    const input = body as { draftOperations?: unknown[]; commandId?: string }
    if (path.endsWith('&quote=true')) return { original_points: 7, discounted_points: input.draftOperations ? 5 : finalPrice, discount_applied: true,
      canvas_version: state.snapshot.collaborationVersion, billing_account_id: '9', pricing_version: input.draftOperations ? null : 'p', can_submit: true }
    if (path.includes('/workflow/invoke?')) return { commandId: input.commandId, taskId: '10', actorUserId: '2', accountId: '9', pricingVersion: 'p', status: 'ACCEPTED' }
    throw new Error('unexpected request')
  })
  const api = new CanvasRuns('1', '2', 'test', localStorage, request)
  const commit = vi.fn(async (a: FormalAction, version: string, verify: () => void) => {
    verify(); expect(version).toBe('8')
    const [n, e] = planSeedanceFormal(state.snapshot, a, catalog)
    if (n.type !== 'createNode' || e.type !== 'createEdge') throw new Error('unexpected operation')
    state.snapshot.graph.nodes.push({ id: n.nodeId, type: n.nodeType, position: n.position, data: n.data })
    state.snapshot.graph.edges.push({ id: e.edgeId, source: e.sourceNodeId, target: e.targetNodeId })
    state.snapshot.nodeRevisions.child = '0'; state.snapshot.edgeRevisions.edge = '0'; state.snapshot.collaborationVersion = '9'
    return '9'
  })
  const runtime = { state: () => state, viewStamp: () => 1, active: () => true, canEdit: () => true, connected: () => true,
    exclusive: async <T>(work: () => Promise<T>) => work(), editor: async () => identity,
    reserve: async (_ids: string[], _session: typeof identity, check: () => void) => {
      check()
      return { verify() {}, release: async () => {} }
    },
    balance() {}, refresh: async () => {}, notify() {}, onError() {}, tracker: createCanvasRunTracker('1'), catalog: () => catalog, commitFormal: commit }
  const service = createGeneration(api, localStorage, 'test:workflow:', runtime)
  return { state, request, commit, view: service.forView(() => {})!, setPrice(value: number) { finalPrice = value } }
}
beforeEach(() => { localStorage.clear(); vi.stubGlobal('crypto', webcrypto) })
it('quotes a frozen draft, saves the formal child and requotes before submitting once', async () => {
  const f = fixture()
  const quote = await f.view.quoteFormal(action)
  expect(f.request.mock.calls[0][1]).toMatchObject({ targetNodeIds: ['child'], draftOperations: [{ type: 'createNode' }, { type: 'createEdge' }] })
  await f.view.submitFormal(action, quote)
  expect(f.commit).toHaveBeenCalledTimes(1)
  expect(f.request.mock.calls[1][1]).toEqual({ expectedCanvasVersion: '9', targetNodeIds: ['child'], executeStrategy: 'single' })
  expect(f.request.mock.calls[2][1]).toMatchObject({ expectedCanvasVersion: '9', targetNodeIds: ['child'], maxPoints: 5 })
  await expect(f.view.submitFormal(action, quote)).rejects.toThrow()
})
it('stops after saving when the formal quote is higher', async () => {
  const f = fixture(); const quote = await f.view.quoteFormal(action); f.setPrice(6)
  await expect(f.view.submitFormal(action, quote)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  expect(f.commit).toHaveBeenCalledTimes(1)
  expect(f.request).toHaveBeenCalledTimes(2)
  await expect(f.view.quoteFormal({ ...action, nodeId: 'again', edgeId: 'again-edge' }))
    .rejects.toMatchObject({ code: 'TOOL_PENDING' })
  expect(f.request).toHaveBeenCalledTimes(2)
})
it('rejects changed, expired and missing metadata before any quote', async () => {
  const f = fixture()
  expect(readSharedSeedanceDraft(source.data.seedanceDraft, 'https://example.test/other')).toBeUndefined()
  f.state.snapshot.graph.nodes[0].data.value = 'https://example.test/other'
  await expect(f.view.quoteFormal(action)).rejects.toThrow()
  expect(f.request).not.toHaveBeenCalled()
})
it('rejects a lost lease or changed draft after quoting, before creating a child', async () => {
  for (const change of ['lease', 'result'] as const) {
    const f = fixture(); const quote = await f.view.quoteFormal(action)
    if (change === 'lease') f.state.ownedLeases.source.lockEpoch = '2'
    else f.state.snapshot.graph.nodes[0].data.value = 'https://example.test/other'
    await expect(f.view.submitFormal(action, quote)).rejects.toThrow()
    expect(f.commit).not.toHaveBeenCalled()
    expect(f.request).toHaveBeenCalledTimes(1)
  }
})
it('refuses to quote a running source or reuse an expired result', async () => {
  const f = fixture()
  f.state.snapshot.graph.nodes[0].data.taskInfo = { status: 'running' }
  await expect(f.view.quoteFormal(action)).rejects.toThrow()
  f.state.snapshot.graph.nodes[0].data.taskInfo = { status: 'success' }
  f.state.snapshot.graph.nodes[0].data.seedanceDraft = { ...source.data.seedanceDraft, expiresAt: 1 }
  await expect(f.view.quoteFormal(action)).rejects.toThrow()
  expect(f.request).not.toHaveBeenCalled()
})
