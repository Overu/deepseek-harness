import { expect, it, vi } from 'vitest'
import { createStoryboardRuns, storyboardInput, type StoryboardSelection } from '../src/collaboration/storyboardRuns'
import { CanvasToolRuns, type ToolInput } from '../src/collaboration/toolRuns'
import type { CanvasSnapshot, EditOperation } from '../src/collaboration/protocol'
import type { ToolLease } from '../src/collaboration/specialty'
import type { ModelCatalog } from '../src/collaboration/nativeMedia'

function setup() {
  let snapshot: CanvasSnapshot = { canvasId: '9', actorUserId: '42', ownerUserId: '42', isOwner: true, name: '',
    collaborationMode: 'COLLAB', collaborationVersion: '8', writeProtocol: 'COLLAB',
    permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: { nodes: [{ id: 'board', type: 'storyboardTool', position: { x: 10, y: 20 }, data: {
      title: '分镜', params: { mode: 'custom', storyboardParams: { model: 'test-model', resolution: '1K' } }, table: {
        columns: [{ field: 'a', title: '场景', width: 200 }], rowsHeight: [200, 200],
        data: [{ a: { type: 'text', value: '第一幕' } }, { a: { type: 'text', value: '第二幕' } }],
      },
    } }], edges: [] }, nodeRevisions: { board: '2' }, edgeRevisions: {} }
  const values = new Map<string, string>()
  const storage: Storage = { get length() { return values.size }, clear: () => values.clear(), getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key)
    },
    setItem: (key, value) => {
      values.set(key, value)
    } }
  const state = { scope: 'STORYBOARD_IMAGES', price: 7, active: true, outcome: 'accepted' as 'accepted' | 'lost', resolve: false,
    accepted: undefined as object | undefined, requests: [] as Array<{ path: string; body?: object }> }
  const manager = new CanvasToolRuns('9', '42', 'test', storage, async (path, body) => {
    state.requests.push({ path, body })
    if (path.includes('&quote=true')) {
      const input = body as ToolInput
      return {
        original_points: state.price,
        discounted_points: state.price,
        discount_applied: false,
        canvas_version: input.expectedCanvasVersion,
        billing_account_id: '42', pricing_version: 'p', pricing_scope: state.scope, tool_type: input.type,
        node_id: input.nodeId, can_submit: true, block_reason: null }
    }
    if (path.includes('/commands/') && path.endsWith('/cancel')) {
      if (!state.resolve) throw new Error('offline')
      const commandId = path.split('/commands/')[1].split('/')[0]
      return { commandId, status: 'COMMITTED', result: state.accepted }
    }
    if (path.includes('/result?')) return { taskId: '77', externalTaskId: 'ext', actorUserId: '42', canvasId: '9',
      status: 'SUCCEEDED', dispatchStatus: 'SUCCEEDED', accountId: '42', pricingVersion: 'p', failureCode: null,
      billingStatus: 'SETTLED', deductDetailId: '1', imageTaskId: '78', result: {} }
    if (path.includes('/external-task?')) {
      const command = body as { commandId: string }
      state.accepted = { commandId: command.commandId, taskId: '77', externalTaskId: 'ext', actorUserId: '42', status: 'ACCEPTED',
        accountId: '42', pricingVersion: 'p' }
      if (state.outcome === 'lost') throw new Error('offline')
      return state.accepted
    }
    throw new Error('unexpected endpoint')
  })
  const commit = vi.fn(async (operations: EditOperation[]) => {
    const next = structuredClone(snapshot)
    for (const op of operations) {
      if (op.type === 'createNode') {
        next.graph.nodes.push({ id: op.nodeId, type: op.nodeType, position: op.position, data: op.data,
          ...(op.extra?.parentId && { parentId: String(op.extra.parentId) }) })
        next.nodeRevisions[op.nodeId] = '0'
      } else if (op.type === 'createEdge') {
        next.graph.edges.push({
          id: op.edgeId,
          source: op.sourceNodeId,
          target: op.targetNodeId,
          sourceHandle: op.sourceHandle,
          targetHandle: op.targetHandle,
        })
        next.edgeRevisions[op.edgeId] = '0'
      } else if (op.type === 'deleteNode') {
        next.graph.nodes = next.graph.nodes.filter(node => node.id !== op.nodeId)
        const incident = next.graph.edges.filter(edge => edge.source === op.nodeId || edge.target === op.nodeId)
        const actual = Object.fromEntries(incident.map(edge => [edge.id, next.edgeRevisions[edge.id]]))
        if (JSON.stringify(Object.keys(actual).sort()) !== JSON.stringify(Object.keys(op.expectedEdgeRevisions ?? {}).sort())) throw new Error('edge mismatch')
        incident.forEach((edge) => { delete next.edgeRevisions[edge.id] })
        next.graph.edges = next.graph.edges.filter(edge => edge.source !== op.nodeId && edge.target !== op.nodeId)
        delete next.nodeRevisions[op.nodeId]
      }
    }
    next.collaborationVersion = String(Number(next.collaborationVersion) + 1)
    snapshot = next
  })
  const lease: ToolLease = { environment: 'test', id: 'board', session: { sessionId: 'session', sessionEpoch: '1', connectionId: 'connection' },
    snapshot: () => snapshot, catalog: () => ({ modelsMap: {}, modelNodePermission: null } as ModelCatalog),
    assertActive() { if (!state.active) throw new Error('lease lost') }, assertExport: vi.fn(), recordActivity: vi.fn(), subscribe: () => () => {}, commit,
    execute: async (_ids, check, action) => { check(); return action(check) },
    project: { read: vi.fn(), write: vi.fn() }, reportError: vi.fn() }
  const resident = { connected: () => true, recover: vi.fn(async () => {}), balance: vi.fn(), notify: vi.fn() }
  const selection: StoryboardSelection = { rows: [1, 0], params: { model: 'test-model', resolution: '1K' } }
  return { lease, selection, state, commit, manager, resident, snapshot: () => snapshot, service: createStoryboardRuns(manager, resident) }
}

it('quotes without modifying the graph and submits the same rows to grouped image outputs', async () => {
  const f = setup(), session = f.service.open(f.lease, f.selection)
  const quote = await session.quote()
  expect(f.commit).not.toHaveBeenCalled()
  expect(f.manager.records()).toHaveLength(0)
  await session.submit(quote)
  const [record] = f.manager.records()
  expect(record.accepted?.taskId).toBe('77')
  expect(record.intent.payload.data).toMatchObject({ data: [{ a: { value: '第一幕' } }, { a: { value: '第二幕' } }],
    childNodeIds: [expect.any(String), expect.any(String)] })
  expect(f.snapshot().graph.nodes.filter(node => node.type === 'image')).toHaveLength(2)
  expect(f.snapshot().graph.nodes.filter(node => node.type === 'group')).toHaveLength(1)
  expect(f.resident.recover).toHaveBeenCalled()
})

it('removes the untouched planned output if the final price increases', async () => {
  const f = setup(), session = f.service.open(f.lease, f.selection)
  const quote = await session.quote()
  f.state.price = 8
  await expect(session.submit(quote)).rejects.toMatchObject({ code: 'PRICE_CHANGED' })
  expect(f.snapshot().graph.nodes.map(node => node.id)).toEqual(['board'])
  expect(f.snapshot().graph.edges).toHaveLength(0)
  expect(f.manager.records()).toHaveLength(0)
})

it('preserves the original output and journal when the server outcome is unknown', async () => {
  const f = setup(), session = f.service.open(f.lease, f.selection)
  const quote = await session.quote()
  f.state.outcome = 'lost'
  await expect(session.submit(quote)).rejects.toThrow('offline')
  expect(f.manager.records()[0]).toMatchObject({ attempted: true, accepted: null })
  expect(f.snapshot().graph.nodes).toHaveLength(4)
  await expect(session.quote()).rejects.toThrow()
  f.state.resolve = true
  await f.service.refresh()
  expect(f.manager.records()[0].accepted).toMatchObject({ taskId: '77' })
  expect(f.state.requests.filter(request => request.path.includes('/external-task?') && !request.path.includes('quote=true'))).toHaveLength(1)
  expect(f.resident.recover).toHaveBeenCalled()
})

it('rejects duplicate, missing and blank storyboard selections', () => {
  const f = setup()
  for (const rows of [[], [0, 0], [-1], [2]]) {
    expect(() => storyboardInput(f.snapshot(), 'board', { ...f.selection, rows }, rows.map(() => crypto.randomUUID()))).toThrow()
  }
})

it('creates and links existing references without uploading, then removes all untouched output when a quote changes', async () => {
  const f = setup()
  const table = f.snapshot().graph.nodes[0].data.table
  if (!table || typeof table !== 'object' || Array.isArray(table)) throw new Error('table missing')
  table.columns = [{ field: 'a', title: '文字', width: 200 }, { field: 'b', title: '参考图', width: 200 }]
  table.data = [{ a: { type: 'text', value: '第一幕' }, b: { type: 'image', value: 'https://example.test/input.png' } },
    { a: { type: 'text', value: '第二幕' }, b: { type: 'empty', value: '' } }]
  const session = f.service.open(f.lease, f.selection)
  const quote = await session.quote()
  f.state.price = 8
  await expect(session.submit(quote)).rejects.toMatchObject({ code: 'PRICE_CHANGED' })
  const first = f.commit.mock.calls[0][0]
  const refs = first.filter(op => op.type === 'createNode' && op.data.type === 'upload')
  expect(refs).toHaveLength(1)
  expect(refs[0]).toMatchObject({ data: { value: 'https://example.test/input.png' } })
  expect(first.filter(op => op.type === 'createEdge')).toHaveLength(3)
  expect(f.snapshot().graph.nodes.map(node => node.id)).toEqual(['board'])
  expect(f.snapshot().graph.edges).toHaveLength(0)
})

it('fences a quote when the editor loses its grant', async () => {
  const f = setup(), session = f.service.open(f.lease, f.selection)
  const quote = await session.quote()
  f.state.active = false
  await expect(session.submit(quote)).rejects.toThrow('lease lost')
  expect(f.commit).not.toHaveBeenCalled()
})

it('retries graph recovery after a finished receipt was saved and recovery failed', async () => {
  const f = setup(), session = f.service.open(f.lease, f.selection)
  await session.submit(await session.quote())
  f.resident.recover.mockRejectedValueOnce(new Error('temporary outage'))
  await expect(f.service.refresh()).rejects.toThrow('temporary outage')
  expect(f.manager.records()[0].task?.status).toBe('SUCCEEDED')
  await f.service.refresh()
  expect(f.resident.recover).toHaveBeenCalledTimes(3)
  expect(f.resident.balance).toHaveBeenCalledTimes(2)
})

it('rejects a non-image batch estimate before staging any outputs', async () => {
  const f = setup()
  f.state.scope = 'SCRIPT_ONLY'
  await expect(f.service.open(f.lease, f.selection).quote()).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  expect(f.commit).not.toHaveBeenCalled()
  expect(f.manager.records()).toHaveLength(0)
})
