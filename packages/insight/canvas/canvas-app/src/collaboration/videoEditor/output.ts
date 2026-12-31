import { allCanvasItems } from '../graph'
import { createBasicNode, editableTool, validateCanvasMaterialUrl, type ModelCatalog } from '../nativeMedia'
import { CollaborationError, type CanvasSnapshot, type EditOperation } from '../protocol'
import type { VideoEditorExport, VideoEditorMedia, VideoEditorMediaType } from './session'

/** Collect connected media using the baseline editor's image, video and audio ordering. */
export function videoEditorInputs(snapshot: CanvasSnapshot, nodeId: string): VideoEditorMedia[] {
  const { nodes, edges } = snapshot.graph
  const selected = new Set<string>()
  const result: VideoEditorMedia[] = []
  for (const edge of edges) {
    if (edge.target !== nodeId || selected.has(edge.source)) continue
    const node = nodes.find(item => item.id === edge.source)
    const kind = typeof edge.targetHandle === 'string' ? edge.targetHandle.split('_')[0] : ''
    if (!node || !['image', 'video', 'audio'].includes(kind) || typeof node.data.value !== 'string' || !node.data.value) continue
    selected.add(node.id)
    result.push({ id: `canvas_${kind}_${edge.id}`, url: node.data.value, mediaType: kind as VideoEditorMediaType,
      name: typeof node.data.title === 'string' ? node.data.title : undefined, source: 'canvas_input' })
  }
  const order = { image: 0, video: 1, audio: 2 }
  return result.sort((a, b) => order[a.mediaType] - order[b.mediaType])
}

/** Plan the source preview, result node and output connection as one revision-checked command. */
export function planVideoEditorOutput(snapshot: CanvasSnapshot, nodeId: string, result: VideoEditorExport,
  catalog: ModelCatalog, ids: { node: string; edge: string }, timestamp: string): EditOperation[] {
  if (result.mediaType !== 'video' && result.mediaType !== 'audio') throw new CollaborationError('INVALID_ARGUMENT', '剪辑输出类型无效')
  validateCanvasMaterialUrl(result.url)
  const node = editableTool(snapshot, nodeId)
  if (node.type !== 'videoEditorTool') throw new CollaborationError('INVALID_ARGUMENT', '节点不是音视频剪辑')
  const revision = snapshot.nodeRevisions[nodeId]
  if (!revision) throw new CollaborationError('VERSION_CONFLICT', '节点版本缺失，请重新读取')
  if (!Number.isFinite(Date.parse(timestamp))) throw new CollaborationError('INVALID_ARGUMENT', '导出时间无效')
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(ids.edge) || allCanvasItems(snapshot.graph).edges.some(edge => edge.id === ids.edge))
    throw new CollaborationError('INVALID_ARGUMENT', '连线编号无效或已存在')
  const { nodes } = allCanvasItems(snapshot.graph)
  const position = { ...node.position }
  const seen = new Set([node.id])
  let parent = node.parentId
  while (typeof parent === 'string' && parent) {
    if (seen.has(parent)) throw new CollaborationError('INVALID_ARGUMENT', '节点分组关系无效')
    seen.add(parent)
    const group = nodes.find(item => item.id === parent && item.type === 'group')
    if (!group) throw new CollaborationError('INVALID_ARGUMENT', '节点分组关系无效')
    position.x += group.position.x; position.y += group.position.y
    parent = group.parentId
  }
  const width = typeof node.width === 'number' && Number.isFinite(node.width) && node.width > 0 ? node.width : 400
  position.x += width + 450
  const child = createBasicNode(snapshot, { type: 'create', nodeType: result.mediaType, nodeId: ids.node,
    position, content: { type: 'media', url: result.url } }, catalog)
  if (child.type !== 'createNode') throw new CollaborationError('INVALID_PROTOCOL', '剪辑输出节点无效')
  child.data.type = 'tool'
  return [
    child,
    { type: 'createEdge', edgeId: ids.edge, sourceNodeId: nodeId, targetNodeId: child.nodeId,
      sourceHandle: `${result.mediaType}_source`, targetHandle: `${result.mediaType}_target`, extra: {} },
    { type: 'patchNode', nodeId, nodeRevision: revision,
      patch: { data: { value: result.url, params: { lastExportUrl: result.url, lastExportAt: timestamp,
        lastExportMediaType: result.mediaType } } }, removePaths: [] },
  ]
}
