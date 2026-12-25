import { beforeEach, expect, it, vi } from 'vitest'
import type { CanvasContext } from '../src/canvas-context'
const mock = vi.hoisted(() => ({
  counts: vi.fn(), inputs: vi.fn(), audio: vi.fn(), allowed: vi.fn(), quote: vi.fn(), cost: vi.fn(),
}))
vi.mock('../src/agent-node-policy', () => ({ getAgentGenerationCounts: mock.counts, validateAgentRunInputs: mock.inputs }))
vi.mock('../src/agent-generation-policy', () => ({ canRunAgentGeneration: () => true }))
vi.mock('../src/canvas-voices', () => ({ verifyAgentAudioVoice: mock.audio }))
vi.mock('../legacy/src/components/canvasFlow/utils/util', () => ({ default: { isAllowRun: mock.allowed } }))
vi.mock('../legacy/src/store/flowStoreCore', () => ({
  buildSingleWorkflowPayload: () => ({ workflowData: { nodes: [], edges: [] } }),
}))
vi.mock('../legacy/src/components/canvasFlow/utils/workflowCost', () => ({ calculateSingleWorkflowCost: mock.cost }))
import { preflightCanvasNode } from '../src/agent-run-preflight'
import { validateCollaborativeRun } from '../src/agent-collaboration-run'

const generation = { images: 1, videos: 0 }
const node = { id: 'n', type: 'image', position: { x: 0, y: 0 }, data: { taskInfo: {} } }
let state = { versionNumber: '9', nodes: [node], edges: [], modelsMap: {}, modelNodePermission: {}, modelMaxPromptMap: {},
  actions: { awaitMutationsIdle: async () => {} }, agentPersistenceIssue: null, versionConflict: false }
const context = Object.assign(Object.create(null), {
  canvasId: '1', store: { getState: () => state }, barrier: { isUncertain: () => false },
  guard: { run: async (f: () => Promise<unknown>) => f(), assertOperationActive: vi.fn() },
  runs: { assertNodeAvailable: vi.fn() }, getInitialization: () => ({ models: { status: 'ready' }, modelPermission: { status: 'ready' } }),
  getInfo: () => ({ readiness: { capabilities: { run: true } } }),
  collaboration: { generation: { quoteAgent: mock.quote } },
}) as CanvasContext
const input = { action: 'node.preflight' as const, nodeId: 'n', expectedVersion: '9' }

beforeEach(() => {
  vi.resetAllMocks()
  state = { ...state, versionNumber: '9', nodes: [node] }
  mock.counts.mockReturnValue(generation)
  mock.allowed.mockResolvedValue({ isAllow: true })
  mock.quote.mockImplementation(async (_id, _version, _session, _request, check) => {
    check()
    return { canvas_version: '9', discounted_points: 2, original_points: 3, remaining_quota_points: 4 }
  })
})

it('uses the shared quote and preserves the caller and legacy preflight fields', async () => {
  const result = await preflightCanvasNode(context, input, undefined, 'session', 'call:preflight')
  expect(result).toEqual({ status: 'preflight', canvasId: '1', version: '9', nodeId: 'n', generation,
    quote: { points: 2, originalPoints: 3, shared: true, remainingQuota: 4 } })
  expect(mock.quote).toHaveBeenCalledWith('n', '9', 'session', 'call:preflight', expect.any(Function))
  expect(mock.cost).not.toHaveBeenCalled()
})

it('accepts a fresh node projection at the same confirmed version', async () => {
  mock.quote.mockImplementation(async (_id, _version, _session, _request, check) => {
    state = { ...state, nodes: [{ ...node }] }
    check()
    return { canvas_version: '9', discounted_points: 2, original_points: 3 }
  })
  expect((await preflightCanvasNode(context, input, undefined, 'session', 'call:preflight')).status).toBe('preflight')
})

it('rejects changed quantity after the shared quote and before recording approval', async () => {
  mock.quote.mockImplementation(async (_id, _version, _session, _request, check) => {
    mock.counts.mockReturnValue({ images: 2, videos: 0 })
    check()
  })
  await expect(preflightCanvasNode(context, input, undefined, 'session', 'call:preflight'))
    .rejects.toMatchObject({ code: 'COUNT_CHANGED', requestPhase: 'not_sent' })
})

it('rejects a newer version before dispatch and keeps execution unopened', async () => {
  state = { ...state, versionNumber: '10' }
  await expect(validateCollaborativeRun(context, '9', [{ nodeId: 'n', generation }]))
    .rejects.toMatchObject({ code: 'VERSION_CONFLICT', requestPhase: 'not_sent' })
  expect(mock.quote).not.toHaveBeenCalled()
})

it('rejects a quote blocked by the server before any run can be submitted', async () => {
  mock.quote.mockResolvedValue({ canvas_version: '9', discounted_points: 0, original_points: 0,
    can_submit: false, block_reason: '成员额度不足' })
  await expect(preflightCanvasNode(context, input, undefined, 'session', 'call:preflight'))
    .rejects.toMatchObject({ code: 'RUN_REJECTED', requestPhase: 'not_sent' })
})
