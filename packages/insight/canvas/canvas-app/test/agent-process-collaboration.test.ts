import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
vi.mock('@/api/workflow', () => ({ updateCanvas: vi.fn(), saveFlow: vi.fn(), excuteWorkFlow: vi.fn() }))
vi.mock('@/components/canvasFlow/utils/mediaDimensionLoader', () => ({ loadIntrinsicMediaDimensions: vi.fn().mockResolvedValue(null) }))
vi.mock('@/utils', () => ({ isSvgImageUrl: () => false, compressImage: vi.fn() }))
vi.mock('@/api/asset', () => ({ getAvailableCapacity: vi.fn() }))
vi.mock('@/components/common/storageLimitManager', () => ({ openStorageLimitDialog: vi.fn() }))
import { createFlowStoreApi } from '../legacy/src/store/flowStoreCore'
import { createCanvasRunTracker } from '../src/canvas-run-tracker'
import { createAgentProcesses, type AgentProcessRuntime } from '../src/agent-process-collaboration'
import { createNativeToolRuns } from '../src/collaboration/nativeToolRun'
import { CanvasToolRuns, type ToolInput, type ToolAccepted } from '../src/collaboration/toolRuns'
import type { CanvasSnapshot, EditOperation, JsonObject } from '../src/collaboration/protocol'
import type { CanvasContext } from '../src/canvas-context'
import { CollaborationError } from '../src/collaboration/protocol'

function storage(): Storage {
  const data = new Map<string, string>()
  return { get length() { return data.size }, key: index => [...data.keys()][index] ?? null,
    clear: () => data.clear(), getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) }, removeItem: (key) => { data.delete(key) } }
}
function fixture(video = false) {
  const saved = storage()
  const store = createFlowStoreApi()
  const tracker = createCanvasRunTracker('9')
  const snapshot: CanvasSnapshot = { canvasId: '9', actorUserId: '42', ownerUserId: '1', name: 'shared', isOwner: false,
    collaborationMode: 'COLLAB', collaborationVersion: '8', writeProtocol: 'COLLAB', collaborationActive: true,
    permissions: { canRead: true, canEdit: true, canExecute: true }, graph: { nodes: [{ id: 'source', type: video ? 'video' : 'image',
      position: { x: 10, y: 20 }, data: { title: 'source', value: 'https://example.test/source.' + (video ? 'mp4' : 'png'), type: 'upload' } }], edges: [] },
    nodeRevisions: { source: '1' }, edgeRevisions: {} }
  const layer = { value: 'layers', label: 'layers', seniorParams: [], params: [
    { field: 'num_layers', label: 'layers', default: 2, choices: [2, 3].map(value => ({ value, label: String(value) })) },
    { field: 'resolution', label: 'resolution', default: '1K', choices: [{ value: '1K', label: '1K' }] },
  ] }
  store.setState({ canvasId: '9', versionNumber: '8', nodes: structuredClone(snapshot.graph.nodes), edges: [],
    modelsMap: { imageLayoutTool: [layer], image: [], video: [] }, modelNodePermission: null,
    toolNodePermission: Object.fromEntries(['highDefinitionTool', 'highDefinitionVideoTool', 'imageLayoutTool'].map(type => [type, { visible: true, enabled: true }])) })
  const context = { canvasId: '9', store, getInfo: () => ({ readiness: { capabilities: { run: true } } }),
    getInitialization: () => ({ models: { status: 'ready' }, modelPermission: { status: 'ready' }, toolPermission: { status: 'ready' } }),
  } as CanvasContext
  const accepted = new Map<string, ToolAccepted>()
  const settings = {
    increase: false,
    loseReply: false,
    allowed: true,
    read: true,
    peerLock: false,
    dispatchWait: undefined as Promise<void> | undefined,
  }
  let sends = 0
  const request = vi.fn(async (path: string, raw?: object) => {
    if (path.includes('quote=true')) {
      const input = raw as ToolInput
      expect(snapshot.graph.nodes.some(node => node.id === input.nodeId)).toBe(true)
      if (Array.isArray(input.data.childNodeIds)) for (const id of input.data.childNodeIds)
        expect(snapshot.graph.nodes.some(node => node.id === id)).toBe(true)
      return { original_points: 7, discounted_points: settings.increase && input.nodeId !== 'source' ? 8 : 7, discount_applied: false,
        canvas_version: input.expectedCanvasVersion, billing_account_id: '1', pricing_version: 'price-1',
        can_submit: true, block_reason: null, tool_type: input.type, node_id: input.nodeId }
    }
    if (path.includes('/commands/')) {
      const command = path.split('/commands/')[1].split(/[/?]/)[0]
      const result = accepted.get(command)
      return { commandId: command, status: result ? 'COMMITTED' : 'CANCELLED', result: result ?? null }
    }
    if (path.includes('/result?')) {
      const record = tools.records()[0]
      const ids = record.intent.payload.data.childNodeIds
      if (!Array.isArray(ids)) throw new Error('missing outputs')
      return { taskId: '77', externalTaskId: 'ext', actorUserId: '42', canvasId: '9', status: 'SUCCEEDED', dispatchStatus: 'DISPATCHED',
        accountId: '1', pricingVersion: 'price-1', failureCode: null, billingStatus: 'SETTLED', deductDetailId: '1',
        result: { childNodeInfo: Object.fromEntries(ids.map(id => [String(id), 'https://example.test/' + id + '.png'])) } }
    }
    if (path.includes('/external-task?')) {
      sends++
      if (settings.dispatchWait) await settings.dispatchWait
      const body = raw as { commandId: string }
      const result: ToolAccepted = { commandId: body.commandId, taskId: '77', externalTaskId: 'ext', actorUserId: '42',
        status: 'ACCEPTED', accountId: '1', pricingVersion: 'price-1' }
      accepted.set(body.commandId, result)
      if (settings.loseReply) throw new Error('reply lost')
      return result
    }
    throw new Error('unexpected call')
  })
  const tools = new CanvasToolRuns('9', '42', 'test', saved, request)
  const readIds = new Set(['source'])
  const runtime: AgentProcessRuntime = { snapshot: () => snapshot,
    catalog: () => ({ modelsMap: store.getState().modelsMap, modelNodePermission: null }), tracker,
    storage: saved, prefix: 'process:test:42:9:', active: () => true, notify: vi.fn(), balance: vi.fn(), recover: vi.fn(async () => {}),
    requireRead(version, session, ids, check) {
      check()
      if (!settings.allowed || !snapshot.permissions.canExecute) throw new CollaborationError('READ_ONLY', 'read only')
      if (!settings.read || session !== 'chat' || version !== snapshot.collaborationVersion || ids.some(id => !readIds.has(id)))
        throw new CollaborationError('VERSION_CONFLICT', 'read first')
    },
    commit: vi.fn(async (operations: EditOperation[], version, session, _requestId, check) => {
      runtime.requireRead(version, session, ['source'], check)
      if (settings.peerLock) throw new CollaborationError('NODE_LOCKED', 'peer lock')
      for (const op of operations) {
        if (op.type === 'createNode') {
          snapshot.graph.nodes.push({ id: op.nodeId, type: op.nodeType, position: op.position, data: op.data })
          snapshot.nodeRevisions[op.nodeId] = '0'; readIds.add(op.nodeId)
        }
        if (op.type === 'createEdge') {
          snapshot.graph.edges.push({ id: op.edgeId, source: op.sourceNodeId, target: op.targetNodeId })
          snapshot.edgeRevisions[op.edgeId] = '0'
        }
      }
      snapshot.collaborationVersion = String(Number(version) + 1)
      store.setState({
        nodes: structuredClone(snapshot.graph.nodes),
        edges: structuredClone(snapshot.graph.edges),
        versionNumber: snapshot.collaborationVersion,
      })
      return snapshot.collaborationVersion
    }),
    resolveGraph: vi.fn(async () => 'CANCELLED' as const),
    async execute(ids, version, session, check, action) {
      const verify = () => runtime.requireRead(version, session, ids, check)
      verify()
      if (settings.peerLock) throw new CollaborationError('NODE_LOCKED', 'peer lock')
      return action({ sessionId: 'edit', sessionEpoch: '1', connectionId: 'socket' }, verify)
    },
  }
  const service = createAgentProcesses(tools, runtime)
  const settle = async () => {
    let record = tools.records()[0]
    if (!record.accepted) record = await tools.resolve(record)
    record = await tools.read(record)
    const result = record.task?.result
    const mapping = result && typeof result === 'object' && !Array.isArray(result) ? result.childNodeInfo : null
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error('missing result')
    for (const [id, value] of Object.entries(mapping)) snapshot.graph.nodes.find(node => node.id === id)!.data.value = value
    await tools.confirmProjection(record)
  }
  return { service, tools, runtime, context, snapshot, settings, tracker, request, settle, sends: () => sends }
}
beforeEach(() => vi.stubGlobal('crypto', webcrypto))
afterEach(() => vi.unstubAllGlobals())

it.each(['image_upscale', 'video_upscale', 'image_layering'] as const)('quotes %s without writing and completes the original Host outputs through the shared task ledger', async (kind) => {
  const f = fixture(kind === 'video_upscale')
  const plan = await f.service.preflight(f.context, { kind, sourceNodeId: 'source' }, '8', 'chat', () => {})
  expect(f.runtime.commit).not.toHaveBeenCalled(); expect(f.sends()).toBe(0)
  const result = await f.service.run(f.context, plan.planId, plan.nodeId, '8', plan.generation, 'old-call', 'chat', () => {})
  expect(result).toMatchObject({ status: 'process_submitted', operationId: 'old-call', outputNodeIds: plan.outputNodeIds })
  expect(f.sends()).toBe(1); expect(f.snapshot.graph.nodes[0].data.value).toContain('/source.')
  await f.settle(); await f.service.refresh()
  expect(f.tracker.get('old-call')).toMatchObject({ phase: 'completed', operationId: 'old-call', products: plan.outputNodeIds.map(nodeId => ({ nodeId, url: 'https://example.test/' + nodeId + '.png' })) })
  await f.service.refresh(); expect(f.sends()).toBe(1)
})

it.each(['permission', 'read', 'conversation', 'lock'] as const)('rejects %s changes before task dispatch', async (reason) => {
  const f = fixture()
  const plan = await f.service.preflight(f.context, { kind: 'image_upscale', sourceNodeId: 'source' }, '8', 'chat', () => {})
  if (reason === 'permission') f.settings.allowed = false
  if (reason === 'read') f.settings.read = false
  if (reason === 'lock') f.settings.peerLock = true
  await expect(f.service.run(f.context, plan.planId, plan.nodeId, '8', plan.generation, 'call', reason === 'conversation' ? 'other' : 'chat', () => {})).rejects.toBeDefined()
  expect(f.sends()).toBe(0); expect(f.snapshot.graph.nodes).toHaveLength(1)
})

it('rechecks the price after saving outputs and never dispatches an increased quote', async () => {
  const f = fixture()
  const plan = await f.service.preflight(f.context, { kind: 'image_upscale', sourceNodeId: 'source' }, '8', 'chat', () => {})
  f.settings.increase = true
  const result = await f.service.run(f.context, plan.planId, plan.nodeId, '8', plan.generation, 'call', 'chat', () => {})
  expect(result).toMatchObject({ status: 'process_partial', error: { code: 'RUN_REJECTED' } })
  expect(f.sends()).toBe(0); expect(f.snapshot.graph.nodes).toHaveLength(3)
})

it('restores the original unknown dispatch and its Host identity without resending', async () => {
  const f = fixture()
  const plan = await f.service.preflight(f.context, { kind: 'image_upscale', sourceNodeId: 'source' }, '8', 'chat', () => {})
  f.settings.loseReply = true
  const result = await f.service.run(f.context, plan.planId, plan.nodeId, '8', plan.generation, 'call', 'chat', () => {})
  expect(result).toMatchObject({ status: 'process_partial', error: { code: 'SUBMISSION_UNKNOWN' } })
  const restored = createAgentProcesses(f.tools, f.runtime)
  restored.restore()
  await f.settle(); await restored.refresh()
  expect(f.tracker.get('call')).toMatchObject({ phase: 'completed', operationId: 'call' })
  expect(f.sends()).toBe(1)
})

it('keeps local-only matting unavailable before writing or quoting', async () => {
  const f = fixture()
  await expect(f.service.preflight(f.context, { kind: 'auto_matting', sourceNodeId: 'source' }, '8', 'chat', () => {})).rejects.toMatchObject({ code: 'UNSUPPORTED_NODE' })
  expect(f.runtime.commit).not.toHaveBeenCalled(); expect(f.request).not.toHaveBeenCalled()
})

it.each(['CANCELLED', 'COMMITTED'] as const)('settles an unknown original graph command only after its %s receipt and allows a new preflight', async (outcome) => {
  const f = fixture()
  const plan = await f.service.preflight(f.context, { kind: 'image_upscale', sourceNodeId: 'source' }, '8', 'chat', () => {})
  const commit = f.runtime.commit
  f.runtime.commit = async (...args) => {
    if (outcome === 'COMMITTED') await commit(...args)
    throw Object.assign(new Error('graph reply lost'), { requestPhase: 'sent_unknown', graphCommandId: 'graph-original' })
  }
  vi.mocked(f.runtime.resolveGraph).mockResolvedValueOnce('UNKNOWN').mockResolvedValueOnce(outcome)
  await expect(f.service.run(f.context, plan.planId, plan.nodeId, '8', plan.generation, 'call', 'chat', () => {}))
    .resolves.toMatchObject({ status: 'process_partial', error: { code: 'SUBMISSION_UNKNOWN' } })
  const restored = createAgentProcesses(f.tools, f.runtime)
  restored.restore()
  await restored.refresh()
  await expect(restored.preflight(f.context, { kind: 'image_upscale', sourceNodeId: 'source' }, f.snapshot.collaborationVersion, 'chat', () => {}))
    .rejects.toMatchObject({ code: 'NODE_BUSY' })
  await restored.refresh()
  expect(f.tracker.get('call')).toMatchObject({ phase: 'failed', operationId: 'call' })
  await expect(restored.preflight(f.context, { kind: 'image_upscale', sourceNodeId: 'source' }, f.snapshot.collaborationVersion, 'chat', () => {}))
    .resolves.toMatchObject({ status: 'process_ready' })
  expect(f.sends()).toBe(0)
  expect(f.runtime.resolveGraph).toHaveBeenCalledTimes(2)
  expect(f.runtime.resolveGraph).toHaveBeenLastCalledWith('graph-original')
})

it('shares the dispatch reservation with native recovery so an in-flight Agent intent cannot be cancelled', async () => {
  const f = fixture()
  let release!: () => void
  f.settings.dispatchWait = new Promise<void>((resolve) => { release = resolve })
  const native = createNativeToolRuns(f.tools, { connected: f.runtime.active, notify: f.runtime.notify,
    recover: f.runtime.recover, balance: f.runtime.balance }, f.service.submittingNodes)
  const plan = await f.service.preflight(f.context, { kind: 'image_upscale', sourceNodeId: 'source' }, '8', 'chat', () => {})
  const pending = f.service.run(f.context, plan.planId, plan.nodeId, '8', plan.generation, 'call', 'chat', () => {})
  try {
    await vi.waitFor(() => expect(f.sends()).toBe(1))
    expect(f.service.submittingNodes.has(plan.nodeId)).toBe(true)
    await native.refresh()
    expect(f.request.mock.calls.some(([path]) => path.includes('/commands/'))).toBe(false)
  } finally { release() }
  await expect(pending).resolves.toMatchObject({ status: 'process_submitted' })
  expect(f.service.submittingNodes.size).toBe(0)
})
