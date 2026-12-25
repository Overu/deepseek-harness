import { expect, it, vi } from 'vitest'
import { planResultSelection, sizeResultSelection } from '../src/collaboration/nativeResults'
import { loadIntrinsicMediaDimensions } from '@/components/canvasFlow/utils/mediaDimensionLoader'
import type { CanvasSnapshot } from '../src/collaboration/protocol'

vi.mock('@/components/canvasFlow/utils/mediaDimensionLoader', () => ({
  loadIntrinsicMediaDimensions: vi.fn(async () => ({ width: 800, height: 400 })),
}))

function snapshot(): CanvasSnapshot {
  return {
    canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: '', collaborationMode: 'COLLAB', writeProtocol: 'COLLAB', collaborationVersion: '8',
    permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: { nodes: [{ id: 'media', type: 'image', position: { x: 0, y: 0 }, width: 400, height: 400,
      data: { value: 'https://example.test/old', product: [{ value: 'https://example.test/old', extra: 'kept' }, { value: 'https://example.test/new', other: { keep: true } }],
        taskInfo: { status: 'success', extra: 'keep' }, params: { prompt: 'keep' }, custom: { keep: true } } }], edges: [] },
    nodeRevisions: { media: '2' }, edgeRevisions: {},
  }
}
const select = (url = 'https://example.test/new') => ({ type: 'selectResult' as const, id: 'media', url })

it.each(['image', 'video'])('selects an existing %s result without changing server-owned fields', (type) => {
  const state = snapshot()
  state.graph.nodes[0].type = type
  const before = structuredClone(state)
  expect(planResultSelection(state, select())).toEqual([{ type: 'patchNode', nodeId: 'media', nodeRevision: '2', patch: { data: { value: 'https://example.test/new' } }, removePaths: [] }])
  expect(state).toEqual(before)
  expect(planResultSelection(state, select('https://example.test/old'))).toEqual([])
})

it('rejects arbitrary URLs, protected nodes, running tasks and unsupported media', () => {
  for (const condition of ['unknown', 'invalid', 'protected', 'running', 'tool', 'upload', 'audio', 'missing-revision', 'virtual'] as const) {
    const state = snapshot()
    const node = state.graph.nodes[0]
    let action = select()
    if (condition === 'unknown') action = select('https://example.test/unlisted')
    if (condition === 'invalid') { action = select('javascript:alert(1)'); node.data.product = [{ value: action.url }] }
    if (condition === 'protected') node.editable = false
    if (condition === 'running') node.data.taskInfo = { status: 'running' }
    if (condition === 'tool') node.data.type = 'tool'
    if (condition === 'upload') node.data.type = 'upload'
    if (condition === 'audio') node.type = 'audio'
    if (condition === 'missing-revision') delete state.nodeRevisions.media
    if (condition === 'virtual') { state.graph.nodes = []; state.graph.virtualNodes = [node] }
    expect(() => planResultSelection(state, action), condition).toThrow()
  }
})

it('writes baseline dimensions together with the selected value', async () => {
  const state = snapshot()
  const [operation] = planResultSelection(state, select())
  await sizeResultSelection(operation, state.graph.nodes[0])
  expect(operation).toMatchObject({ patch: { width: 800, height: 400, measured: { width: 800, height: 400 }, data: {
    value: 'https://example.test/new', dimensionMeta: { sourceValue: 'https://example.test/new', status: 'valid', mode: 'auto' },
  } } })
})

it('keeps the original size when the selected result cannot be measured', async () => {
  vi.mocked(loadIntrinsicMediaDimensions).mockResolvedValueOnce(null)
  const state = snapshot()
  const [operation] = planResultSelection(state, select())
  await sizeResultSelection(operation, state.graph.nodes[0])
  expect(operation).toEqual({ type: 'patchNode', nodeId: 'media', nodeRevision: '2', patch: { data: { value: 'https://example.test/new' } }, removePaths: [] })
})
