import { CollaborationError, type CanvasNode, type CanvasSnapshot, type EditOperation, type JsonObject } from './protocol'
import { allCanvasItems } from './graph'
import type { NodeChanges } from '../../../src/shared/canvas-agent-protocol'

/** Text-only slice of baseline planNativeGraph/nativeNodeDelta (5d657882).
 * These three scalar edits never remove sibling fields or move a group. */
export function planNativeGraph(snapshot: CanvasSnapshot, id: string, changes: NodeChanges, revision: string): EditOperation[] {
  const current = editableText(snapshot, id)
  if (!revision || snapshot.nodeRevisions[id] !== revision) throw conflict()
  const data: JsonObject = {}
  if (changes.text !== undefined && current.data.value !== changes.text) data.value = changes.text
  if (changes.title !== undefined && current.data.title !== changes.title) data.title = changes.title
  if (changes.prompt !== undefined) {
    const params = current.data.params
    if (params != null && (typeof params !== 'object' || Array.isArray(params))) throw new CollaborationError('INVALID_ARGUMENT', '节点参数无法安全修改')
    if (params?.prompt !== changes.prompt) data.params = { prompt: changes.prompt }
  }
  if (!Object.keys(data).length) return []
  return [{ type: 'patchNode', nodeId: id, nodeRevision: revision, patch: { data }, removePaths: [] }]
}

export function editableText(snapshot: CanvasSnapshot, id: string): CanvasNode {
  const node = snapshot.graph.nodes.find(item => item.id === id)
  if (!node) throw new CollaborationError('NODE_NOT_FOUND', '未找到可编辑的普通节点')
  if (node.type !== 'text' || node.editable === false || node.data.type === 'upload' || node.data.type === 'tool')
    throw new CollaborationError('READ_ONLY', '协同编辑仅支持可编辑的普通文本节点')
  const task = node.data.taskInfo
  if (task && typeof task === 'object' && !Array.isArray(task) && task.status === 'running')
    throw new CollaborationError('NODE_RUNNING', '节点正在生成')
  return node
}

export const conflict = () => new CollaborationError('VERSION_CONFLICT', '画布内容或编辑依据已变化，请重新读取节点')

/** The version alone does not bind a read to the target, parent chain and ordered inputs. */
export function nodeDependencies(snapshot: CanvasSnapshot, id: string) {
  const { nodeRevisions, edgeRevisions } = snapshot
  const graph = allCanvasItems(snapshot.graph)
  const node = graph.nodes.find(item => item.id === id)
  if (!node || !nodeRevisions[id]) return
  const parents = []
  let parent = node.parentId
  const seen = new Set<string>()
  while (typeof parent === 'string' && parent) {
    if (seen.has(parent) || !nodeRevisions[parent]) return
    const group = graph.nodes.find(item => item.id === parent)
    if (!group) return
    seen.add(parent)
    parents.push([parent, nodeRevisions[parent], graph.nodes.filter(child => child.parentId === parent).map(child => child.id)])
    parent = group.parentId
  }
  const incoming = graph.edges.filter(edge => edge.target === id)
  if (incoming.some(edge => !edgeRevisions[edge.id] || !nodeRevisions[edge.source])) return
  return JSON.stringify([nodeRevisions[id], parents, incoming.map(edge =>
    [edge.id, edgeRevisions[edge.id], edge.source, nodeRevisions[edge.source], edge.sourceHandle, edge.targetHandle])])
}
