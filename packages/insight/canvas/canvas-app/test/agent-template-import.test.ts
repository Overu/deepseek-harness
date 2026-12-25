import { expect, it } from 'vitest'
import type { Edge, Node } from '@xyflow/react'
import type { CanvasSnapshot } from '../src/collaboration/protocol'
import { planTemplateImport } from '../src/collaboration/templateImport'

const snapshot: CanvasSnapshot = { canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: '',
  collaborationMode: 'COLLAB', collaborationVersion: '3', writeProtocol: 'COLLAB',
  permissions: { canRead: true, canEdit: true, canExecute: true }, graph: { nodes: [], edges: [] }, nodeRevisions: {}, edgeRevisions: {} }
const template = (): { nodes: Node[]; edges: Edge[] } => ({ nodes: [
  { id: 'group', type: 'group', position: { x: 10, y: 20 }, data: { title: '分组' }, style: { width: 800, height: 600 } },
  { id: 'text', type: 'text', parentId: 'group', extent: 'parent', position: { x: 30, y: 40 }, data: { title: '文本', value: '内容', params: { prompt: '描述', model: 'm' } } },
  { id: 'image', type: 'image', position: { x: 1000, y: 20 }, data: { title: '图片', type: 'upload', value: 'https://assets.test/a.png' } },
], edges: [{ id: 'edge', source: 'text', target: 'image', sourceHandle: 'text_source', targetHandle: 'text_target', data: { weight: 2 } }] })

it('remaps groups, nodes and both edge endpoints together while preserving content', () => {
  const { nodes, edges } = template()
  const operations = planTemplateImport(snapshot, nodes, edges)
  expect(operations).toHaveLength(4)
  const group = operations.find(operation => operation.type === 'createNode' && operation.nodeType === 'group')
  const text = operations.find(operation => operation.type === 'createNode' && operation.nodeType === 'text')
  const image = operations.find(operation => operation.type === 'createNode' && operation.nodeType === 'image')
  const edge = operations.find(operation => operation.type === 'createEdge')
  if (!group || group.type !== 'createNode' || !text || text.type !== 'createNode' || !image || image.type !== 'createNode' || !edge || edge.type !== 'createEdge') throw new Error('wrong operation')
  expect(group.nodeId).not.toBe('group')
  expect(text.extra?.parentId).toBe(group.nodeId)
  expect(text.data).toMatchObject({ title: '文本', value: '内容', params: { prompt: '描述', model: 'm' } })
  expect(edge).toMatchObject({ sourceNodeId: text.nodeId, targetNodeId: image.nodeId, extra: { data: { weight: 2 } } })
})

it('rejects missing endpoints, unsupported results, unresolved IDs and unknown node fields', () => {
  for (const bad of ['edge', 'result', 'reference', 'unknown', 'cycle'] as const) {
    const { nodes, edges } = template()
    if (bad === 'edge') edges[0].target = 'missing'
    if (bad === 'result') nodes[2].data.product = [{ value: 'https://assets.test/a.png' }]
    if (bad === 'reference') nodes[1].data.params = { sourceNodeId: 'image' }
    if (bad === 'unknown') Object.assign(nodes[1].data, { future: 'preserve' })
    if (bad === 'cycle') nodes[0].parentId = 'group'
    expect(() => planTemplateImport(snapshot, nodes, edges)).toThrow()
  }
})
