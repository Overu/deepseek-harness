import { beforeEach, expect, it, vi } from 'vitest'
import type { CanvasContext } from '../src/canvas-context'

const mock = vi.hoisted(() => ({
  validate: vi.fn(), check: vi.fn(), preflight: vi.fn(), beginMany: vi.fn(), discard: vi.fn(), unknown: vi.fn(),
  submit: vi.fn(), quote: vi.fn(),
}))
vi.mock('../src/agent-collaboration-run', () => ({ validateCollaborativeRun: mock.validate, checkCollaborativeRun: mock.check }))
vi.mock('../src/agent-run-preflight', () => ({ preflightCanvasNode: mock.preflight }))
import { createCanvasAgentAdapter } from '../src/agent-adapter'

const node = { id: 'node', type: 'image', position: { x: 0, y: 0 }, data: {} }
const generation = { images: 1, videos: 0 }
const state = { versionNumber: '9', nodes: [node], actions: { awaitMutationsIdle: async () => {} } }
const context = Object.assign(Object.create(null), {
  canvasId: '1', initialize: vi.fn(), store: { getState: () => state },
  guard: { run: async (fn: () => Promise<unknown>) => fn(), assertOperationActive: vi.fn() },
  collaboration: { generation: { quoteAgent: mock.quote, submitAgent: mock.submit } },
  runs: { beginMany: mock.beginMany, discard: mock.discard, unknown: mock.unknown },
}) as CanvasContext
const adapter = createCanvasAgentAdapter(context)

beforeEach(() => {
  vi.resetAllMocks()
  mock.validate.mockResolvedValue([node])
  mock.submit.mockImplementation(async (_targets, _version, _session, check) => {
    check()
    return { taskId: '17', version: '10' }
  })
})

it('registers a single run before submitting and returns the established receipt', async () => {
  const result = await adapter.execute({ action: 'node.run', nodeId: 'node', expectedVersion: '9', approvedGeneration: generation },
    undefined, 'call:run', 'session')
  expect(result).toEqual({ status: 'submitted', canvasId: '1', version: '10', nodeId: 'node', taskId: '17', generation })
  expect(mock.beginMany).toHaveBeenCalledWith([{ requestId: 'call:run', node, generation }], 'shared')
  expect(mock.beginMany.mock.invocationCallOrder[0]).toBeLessThan(mock.submit.mock.invocationCallOrder[0])
  expect(mock.submit).toHaveBeenCalledWith([{ requestId: 'call:run', nodeId: 'node', generation }], '9', 'session', expect.any(Function))
  expect(mock.check).toHaveBeenCalled()
})

it('preserves batch node request identities and returns the established batch receipt', async () => {
  const second = { ...node, id: 'other' }
  mock.validate.mockResolvedValue([node, second])
  const result = await adapter.execute({ action: 'workflow.run', expectedVersion: '9', nodeIds: ['node', 'other'],
    approvedGenerations: { node: generation, other: generation }, runRequestIds: { node: 'call:run:0', other: 'call:run:1' },
  }, undefined, 'call:run', 'session')
  expect(result).toEqual({ status: 'submitted', canvasId: '1', version: '10', taskId: '17', nodeIds: ['node', 'other'],
    results: [{ nodeId: 'node', generation }, { nodeId: 'other', generation }] })
  expect(mock.beginMany).toHaveBeenCalledWith([
    { requestId: 'call:run:0', node, generation }, { requestId: 'call:run:1', node: second, generation },
  ], 'shared')
})

it('keeps an uncertain submission tracked and never retries it', async () => {
  mock.submit.mockRejectedValue(Object.assign(new Error('response lost'), { requestPhase: 'sent_unknown' }))
  const result = await adapter.execute({ action: 'node.run', nodeId: 'node', expectedVersion: '9', approvedGeneration: generation },
    undefined, 'call:run', 'session')
  expect(result).toMatchObject({ status: 'submission_unknown', phase: 'run', nodeId: 'node' })
  expect(mock.unknown).toHaveBeenCalledWith('call:run', '9', undefined)
  expect(mock.discard).not.toHaveBeenCalled()
  expect(mock.submit).toHaveBeenCalledTimes(1)
})

it('does not discard an existing tracker when registration rejects a duplicate', async () => {
  mock.beginMany.mockImplementation(() => { throw new Error('duplicate') })
  await adapter.execute({ action: 'node.run', nodeId: 'node', expectedVersion: '9', approvedGeneration: generation },
    undefined, 'call:run', 'session')
  expect(mock.submit).not.toHaveBeenCalled()
  expect(mock.discard).not.toHaveBeenCalled()
})

it('rejects missing routing identity before registration', async () => {
  const result = await adapter.execute({ action: 'node.run', nodeId: 'node', expectedVersion: '9', approvedGeneration: generation })
  expect(result).toMatchObject({ status: 'rejected', error: { code: 'INVALID_ARGUMENT' } })
  expect(mock.beginMany).not.toHaveBeenCalled()
  expect(mock.submit).not.toHaveBeenCalled()
})
