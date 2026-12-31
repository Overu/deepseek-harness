import { expect, it, vi } from 'vitest'
import { createVideoProcessing } from '../src/collaboration/videoProcessing'
import { CanvasToolRuns, type ToolInput } from '../src/collaboration/toolRuns'
import type { CanvasSnapshot, EditOperation, JsonObject } from '../src/collaboration/protocol'
import type { ToolLease } from '../src/collaboration/specialty'
import type { ModelCatalog } from '../src/collaboration/nativeMedia'

function storage(): Storage {
  const values = new Map<string, string>()
  return { get length() { return values.size }, clear: () => values.clear(), getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key)
    },
    setItem: (key, value) => {
      values.set(key, value)
    } }
}

function setup() {
  let snapshot: CanvasSnapshot = { canvasId: '9', actorUserId: '42', ownerUserId: '42', isOwner: true, name: '',
    collaborationMode: 'COLLAB', collaborationVersion: '8', writeProtocol: 'COLLAB',
    permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: { nodes: [
      { id: 'video', type: 'video', position: { x: 0, y: 0 }, data: { value: 'https://example.invalid/input.mp4' } },
      { id: 'tool', type: 'videoProcessTool', position: { x: 500, y: 0 }, data: { params: {
        modelId: 'seedance-2.5', algorithmTaskType: 'async_video_editing_create', prompt: '', resolution: '720p', duration: -1,
      } } },
    ], edges: [{ id: 'input', source: 'video', target: 'tool', sourceHandle: 'video_source', targetHandle: 'video_target' }] },
    nodeRevisions: { video: '1', tool: '2' }, edgeRevisions: { input: '1' },
  }
  const state = { nextPrice: 7, active: true, outcome: 'accepted' as 'accepted' | 'lost', resolution: 'offline' as 'offline' | 'committed',
    requests: [] as Array<{ path: string; body?: object; method?: string }>, accepted: undefined as object | undefined }
  const saved = storage()
  const call = vi.fn(async (path: string, body?: object, method?: 'GET' | 'POST'): Promise<unknown> => {
    state.requests.push({ path, body, method })
    if (path.includes('&quote=true')) {
      const input = body as ToolInput
      return {
        original_points: state.nextPrice,
        discounted_points: state.nextPrice,
        discount_applied: false,
        canvas_version: input.expectedCanvasVersion,
        billing_account_id: '42', pricing_version: 'p', tool_type: input.type, node_id: input.nodeId, can_submit: true, block_reason: null }
    }
    if (path.includes('/commands/') && path.endsWith('/cancel')) {
      if (state.resolution === 'offline') throw new Error('connection lost')
      const commandId = path.split('/commands/')[1].split('/')[0]
      return { commandId, status: 'COMMITTED', result: state.accepted }
    }
    if (path.includes('/result?')) return { taskId: '77', externalTaskId: 'ext', actorUserId: '42', canvasId: '9', status: 'SUCCEEDED',
      dispatchStatus: 'DISPATCHED', accountId: '42', pricingVersion: 'p', failureCode: null, billingStatus: 'SETTLED',
      deductDetailId: '1', result: { videoUrls: ['https://example.invalid/result.mp4'] } }
    if (path.includes('/external-task?')) {
      const command = body as { commandId: string }
      state.accepted = { commandId: command.commandId, taskId: '77', externalTaskId: 'ext', actorUserId: '42', status: 'ACCEPTED',
        accountId: '42', pricingVersion: 'p' }
      if (state.outcome === 'lost') throw new Error('connection lost')
      return state.accepted
    }
    throw new Error('unexpected endpoint')
  })
  const manager = new CanvasToolRuns('9', '42', 'test', saved, call)
  const recover = vi.fn(async () => {})
  const balance = vi.fn()
  const notify = vi.fn()
  const commit = vi.fn(async (operations: EditOperation[]) => {
    const next = structuredClone(snapshot)
    for (const operation of operations) {
      if (operation.type === 'createNode') {
        next.graph.nodes.push({ id: operation.nodeId, type: operation.nodeType, position: operation.position, data: operation.data })
        next.nodeRevisions[operation.nodeId] = '0'
      } else if (operation.type === 'createEdge') {
        const edges = operation.virtual ? (next.graph.virtualEdges ??= []) : next.graph.edges
        edges.push({ id: operation.edgeId, source: operation.sourceNodeId, target: operation.targetNodeId,
          sourceHandle: operation.sourceHandle, targetHandle: operation.targetHandle })
        next.edgeRevisions[operation.edgeId] = '0'
      } else if (operation.type === 'deleteNode') {
        next.graph.nodes = next.graph.nodes.filter(node => node.id !== operation.nodeId)
        next.graph.edges = next.graph.edges.filter(edge => edge.source !== operation.nodeId && edge.target !== operation.nodeId)
        delete next.nodeRevisions[operation.nodeId]
      } else if (operation.type === 'patchNode') {
        const node = next.graph.nodes.find(item => item.id === operation.nodeId)!
        const patch = operation.patch?.data as JsonObject
        node.data = { ...node.data, ...patch }
        next.nodeRevisions[operation.nodeId] = String(Number(next.nodeRevisions[operation.nodeId]) + 1)
      }
    }
    next.collaborationVersion = String(Number(next.collaborationVersion) + 1)
    snapshot = next
  })
  const lease: ToolLease = { environment: 'test', recordActivity: vi.fn(), id: 'tool', session: { sessionId: 'session', sessionEpoch: '1', connectionId: 'connection' },
    snapshot: () => snapshot, catalog: () => ({ modelsMap: {}, modelNodePermission: null } as ModelCatalog),
    assertExport: vi.fn(), assertActive() { if (!state.active) throw new Error('lease lost') }, subscribe: () => () => {}, commit,
    execute: async (_ids, check, action) => { check(); return action(check) },
    project: { read: vi.fn(), write: vi.fn() }, reportError: vi.fn(),
  }
  const resident = { connected: () => true, recover, balance, notify }
  const service = createVideoProcessing(manager, resident)
  return { service, manager, resident, lease, state, snapshot: () => snapshot, saved, call, commit }
}

it('rechecks price with bound output and submits exactly the confirmed tool', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  await session.submit(quote)
  const [record] = f.manager.records()
  expect(record.accepted).toMatchObject({ taskId: '77', actorUserId: '42' })
  expect(record.intent.payload).toMatchObject({ expectedCanvasVersion: '9', nodeId: 'tool', type: 'VIDEO_PROCESS', maxPoints: 7 })
  const output = record.intent.payload.data.childNodeIds
  expect(output).toEqual([expect.any(String)])
  expect(f.snapshot().graph.nodes.find(node => node.id === output![0])).toMatchObject({ type: 'video', data: { type: 'tool', value: '' } })
  expect(f.snapshot().graph.edges.some(edge => edge.source === 'tool' && edge.target === output![0])).toBe(true)
  expect(f.resident.recover).toHaveBeenCalled()
})

it('does not submit after the final price increases and removes the untouched output', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  f.state.nextPrice = 8
  await expect(session.submit(quote)).rejects.toMatchObject({ code: 'PRICE_CHANGED' })
  expect(f.manager.records()).toEqual([])
  expect(f.snapshot().graph.nodes.map(node => node.id)).toEqual(['video', 'tool'])
  expect(f.state.requests.filter(request => request.path.includes('/external-task?') && !request.path.includes('quote=true'))).toHaveLength(0)
})

it('preserves the original record and output when the submission receipt is lost', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  f.state.outcome = 'lost'
  await expect(session.submit(quote)).rejects.toThrow('connection lost')
  expect(f.manager.records()).toHaveLength(1)
  expect(f.manager.records()[0]).toMatchObject({ attempted: true, accepted: null })
  expect(f.snapshot().graph.nodes).toHaveLength(3)
  await expect(session.quote()).rejects.toBeDefined()
})

it('recovers a committed lost receipt and its terminal task without resubmitting', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  f.state.outcome = 'lost'
  await expect(session.submit(quote)).rejects.toThrow('connection lost')
  f.state.resolution = 'committed'
  const restored = createVideoProcessing(new CanvasToolRuns('9', '42', 'test', f.saved, f.call), f.resident)
  await restored.refresh()
  expect(f.manager.records()[0].accepted).toMatchObject({ taskId: '77' })
  await restored.refresh()
  expect(f.manager.records()[0].task).toMatchObject({ status: 'SUCCEEDED', billingStatus: 'SETTLED' })
  expect(f.state.requests.filter(request => request.path.includes('/external-task?') && !request.path.includes('quote=true'))).toHaveLength(1)
  expect(f.resident.recover).toHaveBeenCalled()
})

it('rejects confirmation after the node lease is lost before creating an output', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  expect(session.getState().active).toBe(true)
  f.state.active = false
  expect(session.getState()).toMatchObject({ active: false, canEdit: false, canExecute: false, version: '8' })
  await expect(session.submit(quote)).rejects.toThrow('lease lost')
  expect(f.commit).not.toHaveBeenCalled()
  expect(f.manager.records()).toEqual([])
})

it('rejects confirmation after the canvas version changes', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  f.snapshot().collaborationVersion = '9'
  await expect(session.submit(quote)).rejects.toBeDefined()
  expect(f.commit).not.toHaveBeenCalled()
  expect(f.manager.records()).toEqual([])
})

it.each(['edge', 'video', 'tool'])('excludes a virtual %s before quoting or creating an output', async (part) => {
  const f = setup()
  const graph = f.snapshot().graph
  if (part === 'edge') {
    graph.virtualEdges = graph.edges
    graph.edges = []
  } else {
    graph.virtualNodes = graph.nodes.filter(node => node.id === part)
    graph.nodes = graph.nodes.filter(node => node.id !== part)
  }
  const session = f.service.open(f.lease)
  await expect(session.quote()).rejects.toThrow()
  expect(f.call).not.toHaveBeenCalled()
  expect(f.commit).not.toHaveBeenCalled()
})

it('keeps the real input when a virtual video is attached to the same port', async () => {
  const f = setup()
  const graph = f.snapshot().graph
  graph.virtualNodes = [{ ...graph.nodes[0], id: 'display', data: { value: 'https://example.invalid/ignore.mp4' } }]
  graph.virtualEdges = [{ ...graph.edges[0], id: 'display-edge', source: 'display' }]
  const session = f.service.open(f.lease)
  expect(session.getState()).toMatchObject({ single: true, videoUrl: graph.nodes[0].data.value })
  await session.quote()
  expect(JSON.stringify(f.state.requests)).not.toContain('ignore.mp4')
})

it.each([false, true])('retries only the failed projection of a settled video task (restart %s)', async (restart) => {
  const f = setup()
  const session = f.service.open(f.lease)
  await session.submit(await session.quote())
  f.resident.recover.mockClear().mockRejectedValueOnce(new Error('offline'))
  f.resident.balance.mockClear()
  await expect(f.service.refresh()).rejects.toThrow('offline')
  expect(f.manager.records()[0]).toMatchObject({ projectionPending: true, task: { status: 'SUCCEEDED' } })
  const restored = restart ? createVideoProcessing(new CanvasToolRuns('9', '42', 'test', f.saved, f.call), f.resident) : f.service
  const requests = f.call.mock.calls.length
  await restored.refresh()
  await restored.refresh()
  expect(f.resident.recover).toHaveBeenCalledTimes(2)
  expect(f.resident.balance).toHaveBeenCalledTimes(1)
  expect(f.manager.records()[0].projectionPending).toBeUndefined()
  expect(f.call).toHaveBeenCalledTimes(requests)
})
