import { expect, it } from 'vitest'
import { planGraphAction } from '../src/collaboration/graphActions'
import { planMaterialChange, validateCanvasMaterialUrl } from '../src/collaboration/nativeMedia'
import type { CanvasSnapshot } from '../src/collaboration/protocol'

function snapshot(): CanvasSnapshot {
  return {
    canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: '', collaborationMode: 'COLLAB', writeProtocol: 'COLLAB', collaborationVersion: '8',
    permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: { nodes: [{ id: 'image', type: 'image', position: { x: 0, y: 0 }, data: { title: '原始', value: 'https://example.test/old', type: 'upload', params: { prompt: 'old', model: 'x' }, product: [{ value: 'old' }] } }], edges: [{ id: 'edge', source: 'image', target: 'image' }] },
    nodeRevisions: { image: '2' }, edgeRevisions: { edge: '1' },
  }
}

it('plans a single image replacement with the baseline source-change marker and original revision', () => {
  const state = snapshot()
  const [operation] = planMaterialChange(state, 'image', 'https://example.test/new')
  expect(operation).toMatchObject({ type: 'patchNode', nodeId: 'image', nodeRevision: '2', removePaths: [],
    patch: { data: { value: 'https://example.test/new', type: 'upload', params: { prompt: '', imageFileChange: {
      id: expect.any(String), previousUrl: 'https://example.test/old', url: 'https://example.test/new',
    } } } } })
  expect(state.graph.nodes[0].data).toMatchObject({ value: 'https://example.test/old', params: { model: 'x' }, product: [{ value: 'old' }] })
  expect(state.graph.edges).toHaveLength(1)
  expect(planMaterialChange(state, 'image', 'https://example.test/old')).toEqual([])
})

it('retains the original image identity when completing an interrupted baseline replacement', () => {
  const state = snapshot()
  state.graph.nodes[0].data.value = ''
  state.graph.nodes[0].data.params = { imageFileChange: { id: 'prior', previousUrl: 'https://example.test/old', url: '' } }
  expect(planMaterialChange(state, 'image', 'https://example.test/new')[0]).toMatchObject({ patch: { data: { params: { imageFileChange: { previousUrl: 'https://example.test/old' } } } } })
})

it('rejects invalid URLs, protected or running nodes and stale revisions', () => {
  for (const url of ['javascript:alert(1)', 'https://name:password@example.test/x', '/relative', ' https://example.test/x']) {
    expect(() => validateCanvasMaterialUrl(url)).toThrow()
  }
  for (const condition of ['protected', 'running', 'tool', 'revision'] as const) {
    const state = snapshot()
    if (condition === 'protected') state.graph.nodes[0].editable = false
    if (condition === 'running') state.graph.nodes[0].data.taskInfo = { status: 'running' }
    if (condition === 'tool') state.graph.nodes[0].data.type = 'tool'
    if (condition === 'revision') delete state.nodeRevisions.image
    expect(() => planMaterialChange(state, 'image', 'https://example.test/new')).toThrow()
  }
})

it('plans separately named pasted text and existing media in one create batch', () => {
  const catalog = { modelsMap: {}, modelNodePermission: null }
  const result = planGraphAction(snapshot(), { type: 'createBatch', items: [
    { type: 'create', nodeType: 'text', position: { x: 1, y: 2 }, nodeId: 'text-id', content: { type: 'text', value: '内容' } },
    { type: 'create', nodeType: 'image', position: { x: 3, y: 4 }, nodeId: 'first-image', content: { type: 'media', url: 'https://example.test/a' } },
    { type: 'create', nodeType: 'image', position: { x: 5, y: 6 }, nodeId: 'second-image', content: { type: 'media', url: 'https://example.test/b' } },
  ] }, catalog)
  expect(result).toHaveLength(3)
  expect(result[0]).toMatchObject({ type: 'createNode', nodeId: 'text-id', data: { value: '内容' } })
  expect(result[1]).toMatchObject({ type: 'createNode', nodeId: 'first-image', data: { value: 'https://example.test/a', type: 'upload', params: { prompt: '' } } })
  expect(result[2]).toMatchObject({ type: 'createNode', nodeId: 'second-image', data: { value: 'https://example.test/b' } })
  if (result[1].type !== 'createNode' || result[2].type !== 'createNode') throw new Error('expected nodes')
  expect(result[1].data.title).not.toBe(result[2].data.title)
  expect(() => planGraphAction(snapshot(), { type: 'createBatch', items: [
    { type: 'create', nodeType: 'text', position: { x: 0, y: 0 }, nodeId: 'same' },
    { type: 'create', nodeType: 'text', position: { x: 1, y: 1 }, nodeId: 'same' },
  ] }, catalog)).toThrow()
})
