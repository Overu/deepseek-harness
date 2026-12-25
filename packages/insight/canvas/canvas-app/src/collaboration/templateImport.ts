import type { Edge, Node } from '@xyflow/react'
import util from '@/components/canvasFlow/utils/util'
import toolUtil from '@/components/canvasFlow/utils/toolUtil'
import { allCanvasItems } from './graph'
import { validateCanvasMaterialUrl } from './nativeMedia'
import { CollaborationError, MAX_CANVAS_COMMAND_OPERATIONS, type CanvasSnapshot, type EditOperation, type Json, type JsonObject } from './protocol'

const invalid = (): never => { throw new CollaborationError('INVALID_ARGUMENT', '此模板包含暂不支持安全导入的节点、结果或引用') }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const json = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json
const restricted =
  /(?:(?:node|edge|task|asset|source).?id|project|reference|imageFileChange|seedanceDraft)|^(?:id|source|target|nodes|edges|task|asset)$/i
const dataFields = new Set(['title', 'params', 'value', 'titleStyle', 'dimensionMeta', 'type', 'time', 'taskInfo', 'product'])
const nodeFields = new Set(['id', 'type', 'position', 'data', 'style', 'measured', 'width', 'height', 'parentId', 'extent', 'zIndex', 'selected', 'dragging', 'editable', 'deletable', 'showRunButton'])
const edgeFields = new Set(['id', 'source', 'target', 'sourceHandle', 'targetHandle', 'type', 'label', 'style', 'data', 'className', 'animated', 'zIndex', 'markerStart', 'markerEnd', 'selected', 'deletable'])
const references = (value: unknown, ids: Set<string>): boolean => {
  if (typeof value === 'string') return ids.has(value)
  if (Array.isArray(value)) return value.some(item => references(item, ids))
  if (!object(value)) return false
  return Object.entries(value).some(([key, item]) => (key !== 'modelId' && restricted.test(key) && item != null && item !== '') || references(item, ids))
}

/** Copy simple template nodes, groups and edges in one collaboration command. */
export function planTemplateImport(snapshot: CanvasSnapshot, nodes: Node[], edges: Edge[]): EditOperation[] {
  if (
    !Array.isArray(nodes) ||
    !nodes.length ||
    !Array.isArray(edges) ||
    nodes.length + edges.length > MAX_CANVAS_COMMAND_OPERATIONS
  )
    return invalid()
  if (nodes.some(node => !node || typeof node !== 'object')) return invalid()
  const ids = new Set(nodes.map(node => node.id))
  if (ids.size !== nodes.length || nodes.some(node => !node || typeof node.id !== 'string' || !node.id ||
    !['text', 'image', 'video', 'audio', 'group'].includes(node.type ?? '') || !object(node.data) || !object(node.position) ||
    !Number.isFinite(node.position.x) || !Number.isFinite(node.position.y) || Object.keys(node).some(key => !nodeFields.has(key)) ||
    Object.keys(node.data).some(key => !dataFields.has(key)))) return invalid()
  for (const node of nodes) {
    const data = node.data
    const extras = node as Node & Record<string, unknown>
    if (['editable', 'deletable', 'showRunButton'].some(key => extras[key] !== undefined && typeof extras[key] !== 'boolean')) return invalid()
    if (data.type === 'tool' || (data.type !== undefined && data.type !== 'upload') ||
        (data.value !== undefined && typeof data.value !== 'string') || (data.params !== undefined && !object(data.params)) ||
        (typeof data.value === 'string' && !!data.value && ['image', 'video', 'audio'].includes(node.type ?? '') && data.type !== 'upload') ||
        (data.product !== undefined && (!Array.isArray(data.product) || data.product.length)) ||
        (data.taskInfo !== undefined && (!object(data.taskInfo) || Object.entries(data.taskInfo).some(([key, value]) =>
          key === 'status' ? value !== 'success' : !['taskId', 'errorMsg'].includes(key) || (value !== '' && value != null)))) ||
        references(data.params, ids)) return invalid()
    if (typeof data.value === 'string' && data.value && ['image', 'video', 'audio'].includes(node.type ?? '')) validateCanvasMaterialUrl(data.value)
    if (node.parentId && (!ids.has(node.parentId) || nodes.find(item => item.id === node.parentId)?.type !== 'group')) return invalid()
    const seen = new Set([node.id])
    let parent = node.parentId
    while (parent) {
      if (seen.has(parent)) return invalid()
      seen.add(parent); parent = nodes.find(item => item.id === parent)?.parentId
    }
  }
  if (edges.some(edge => !edge || !ids.has(edge.source) || !ids.has(edge.target) || Object.keys(edge).some(key => !edgeFields.has(key)) ||
    (object(edge.data) && edge.data.virtual === true) || references(edge.data, ids))) return invalid()
  const existing = allCanvasItems(snapshot.graph).nodes as Node[]
  const top = nodes.filter(node => !node.parentId)
  const { newNodes, newEdges } = util.addTemplateNodesAndEdges(nodes, edges, toolUtil.getMaxX(existing) + 200,
    toolUtil.getMinY(existing), toolUtil.getMinX(top), toolUtil.getMinY(top))
  const depth = (node: Node): number => node.parentId ? 1 + depth(newNodes.find(item => item.id === node.parentId)!) : 0
  const operations: EditOperation[] = [...newNodes].sort((a, b) => depth(a) - depth(b)).map((node) => {
    const data: JsonObject = {}
    const extra: JsonObject = {}
    const nodeData = node.data as Record<string, unknown>
    const extraSource = node as Node & Record<string, unknown>
    for (const key of ['title', 'params', 'value', 'titleStyle', 'dimensionMeta', 'type']) if (nodeData[key] !== undefined) data[key] = json(nodeData[key])
    for (const key of ['style', 'measured', 'width', 'height', 'parentId', 'extent', 'zIndex', 'editable', 'deletable', 'showRunButton'] as const)
      if (extraSource[key] !== undefined && extraSource[key] !== null) extra[key] = json(extraSource[key])
    return { type: 'createNode', nodeId: node.id, nodeType: node.type!, position: node.position, data, extra }
  })
  for (const edge of newEdges) {
    const extra: JsonObject = {}
    for (const key of ['type', 'label', 'style', 'data', 'className', 'animated', 'zIndex', 'markerStart', 'markerEnd', 'deletable'] as const)
      if (edge[key] !== undefined && edge[key] !== null) extra[key] = json(edge[key])
    operations.push({ type: 'createEdge', edgeId: edge.id, sourceNodeId: edge.source, targetNodeId: edge.target,
      sourceHandle: edge.sourceHandle ?? null, targetHandle: edge.targetHandle ?? null, extra })
  }
  return operations
}
