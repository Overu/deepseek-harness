import type { Edge, Node } from '@xyflow/react'
import { layoutSelectedNodes, type LayoutMode } from '@/components/canvasFlow/utils/autoLayout'
import toolUtil from '@/components/canvasFlow/utils/toolUtil'
import { validateNodeTitle } from '@/components/canvasFlow/utils/nodeNaming'
import util from '@/components/canvasFlow/utils/util'
import { allCanvasItems } from './graph'
import { CollaborationError, type CanvasNode, type CanvasSnapshot, type EditOperation, type JsonObject } from './protocol'

export type GroupAction =
  | { type: 'group'; ids: string[] }
  | { type: 'ungroup'; id: string }
  | { type: 'renameGroup'; id: string; title: string }
  | { type: 'layout'; ids: string[]; mode: LayoutMode }

const invalid = (message: string): never => { throw new CollaborationError('INVALID_ARGUMENT', message) }

/** Resolve a nested node's position for nodes created outside its groups. */
export function absoluteNodePosition(entry: CanvasNode, node: (id: string) => CanvasNode) {
  const position = { ...entry.position }
  const visited = new Set([entry.id])
  let parent = entry.parentId
  while (typeof parent === 'string' && parent) {
    if (visited.has(parent)) return invalid('节点分组关系无效')
    visited.add(parent)
    const current = node(parent)
    if (current.type !== 'group') return invalid('节点分组关系无效')
    position.x += current.position.x
    position.y += current.position.y
    parent = current.parentId
  }
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return invalid('节点位置无效')
  return position
}

/** Translate the baseline grouping and layout rules to one versioned collaboration command. */
export function planGroupAction(snapshot: CanvasSnapshot, action: GroupAction): EditOperation[] {
  const { nodes, edges } = allCanvasItems(snapshot.graph)
  const byId = new Map(nodes.map(node => [node.id, node]))
  const node = (id: string) => byId.get(id) ?? invalid('节点不存在，请重新读取画布')
  const revision = (id: string) => snapshot.nodeRevisions[id] ?? invalid('节点版本缺失，请重新读取画布')
  const absolute = (entry: CanvasNode) => absoluteNodePosition(entry, node)
  const patchParent = (entry: CanvasNode, position: { x: number; y: number }, parent?: string): EditOperation => ({
    type: 'patchNode', nodeId: entry.id, nodeRevision: revision(entry.id),
    patch: { position, ...(parent ? { parentId: parent, extent: 'parent' } : {}) },
    removePaths: parent ? [] : ['/parentId', '/extent'].filter(field => entry[field.slice(1)] != null),
  })
  const deletableGroup = (group: CanvasNode) => {
    if (group.type !== 'group' || group.data.ungroupable === false || group.deletable === false)
      invalid('当前分组不允许解组')
    if (edges.some(edge => edge.source === group.id || edge.target === group.id))
      invalid('分组存在连线，请先处理连线')
    revision(group.id)
  }
  const ensureMovable = (entry: CanvasNode) => {
    if (entry.draggable === false || entry.editable === false) invalid('所选节点不能移动')
  }
  if (action.type === 'renameGroup') {
    const group = node(action.id)
    if (group.type !== 'group' || group.editable === false) return invalid('当前分组不允许重命名')
    const result = validateNodeTitle({
      existingNodes: nodes.map(entry => ({ ...entry, data: entry.data } as Node)),
      nodeId: action.id,
      nextTitle: action.title })
    if (!result.ok) return invalid(result.reason === 'duplicate' ? '节点名称已存在' : '请输入分组名称')
    if (result.title === group.data.title) return []
    return [{ type: 'patchNode', nodeId: group.id, nodeRevision: revision(group.id), patch: { data: { title: result.title } }, removePaths: [] }]
  }
  if (action.type === 'ungroup') {
    const group = node(action.id)
    deletableGroup(group)
    const children = nodes.filter(entry => entry.parentId === group.id)
    const operations = children.map((entry) => {
      ensureMovable(entry)
      return patchParent(entry, absolute(entry))
    })
    operations.push({ type: 'deleteNode', nodeId: group.id, nodeRevision: revision(group.id), expectedEdgeRevisions: {} })
    return operations
  }
  if (action.ids.length < 2 || new Set(action.ids).size !== action.ids.length) return invalid('请选择至少两个不同的节点')
  const selected = action.ids.map(node)
  if (action.type === 'layout') {
    if (!['grid', 'vertical', 'horizontal'].includes(action.mode)) return invalid('排列方式无效')
    const flowNodes = nodes.map(entry => ({ ...entry, data: entry.data } as Node))
    const flowEdges = edges.map(entry => ({ ...entry } as Edge))
    const flowSelected = action.ids.map(id => flowNodes.find(entry => entry.id === id)!)
    const updates = layoutSelectedNodes(flowSelected, flowEdges, flowNodes, action.mode)
    return updates.flatMap((update) => {
      const current = node(update.id)
      ensureMovable(current)
      const patch: JsonObject = {}
      if (update.position && (update.position.x !== current.position.x || update.position.y !== current.position.y)) {
        if (!Number.isFinite(update.position.x) || !Number.isFinite(update.position.y)) return invalid('节点位置无效')
        patch.position = update.position
      }
      if (update.style && JSON.stringify(update.style) !== JSON.stringify(current.style)) patch.style = update.style
      return Object.keys(patch).length ? [{ type: 'patchNode' as const, nodeId: current.id, nodeRevision: revision(current.id), patch, removePaths: [] }] : []
    })
  }
  const selectedIds = new Set(action.ids)
  const parentIds = new Set<string>()
  for (const entry of selected) {
    ensureMovable(entry)
    let parent = entry.parentId
    const visited = new Set([entry.id])
    while (typeof parent === 'string' && parent) {
      if (visited.has(parent) || selectedIds.has(parent)) return invalid('不能同时组合分组及其子节点')
      visited.add(parent)
      const current = node(parent)
      if (current.type !== 'group') return invalid('节点分组关系无效')
      parent = current.parentId
    }
    if (typeof entry.parentId === 'string' && entry.parentId) parentIds.add(entry.parentId)
  }
  const oldGroups = [...parentIds].map(node)
  for (const group of oldGroups) {
    deletableGroup(group)
    let parent = group.parentId
    while (typeof parent === 'string' && parent) {
      if (parentIds.has(parent)) return invalid('请分别处理嵌套的原分组')
      parent = node(parent).parentId
    }
  }
  // The baseline dissolves each selected child's original group before creating the new one.
  const selectedAbsolute = selected.map(entry => ({ ...entry, position: absolute(entry), data: entry.data } as Node))
  const group = util.creatGroupNode(toolUtil.getNodesRange(selectedAbsolute))
  const data: JsonObject = { title: typeof group.data.title === 'string' ? group.data.title : '组' }
  const style = group.style as { width: number; height: number }
  const operations: EditOperation[] = [{ type: 'createNode', nodeId: group.id, nodeType: 'group', position: group.position,
    data, extra: { style: { width: style.width, height: style.height } } }]
  for (const entry of nodes) {
    if (selectedIds.has(entry.id)) {
      const position = absolute(entry)
      operations.push(patchParent(entry, { x: position.x - group.position.x, y: position.y - group.position.y }, group.id))
    } else if (typeof entry.parentId === 'string' && parentIds.has(entry.parentId)) {
      ensureMovable(entry)
      operations.push(patchParent(entry, absolute(entry)))
    }
  }
  for (const groupToDelete of oldGroups) operations.push({ type: 'deleteNode', nodeId: groupToDelete.id,
    nodeRevision: revision(groupToDelete.id), expectedEdgeRevisions: {} })
  return operations
}
