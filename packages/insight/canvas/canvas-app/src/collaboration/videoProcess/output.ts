import { allCanvasItems } from '../graph'
import { createBasicNode, type ModelCatalog } from '../nativeMedia'
import { CollaborationError, type CanvasSnapshot, type EditOperation } from '../protocol'

/**
 * Construct the baseline video output and its connection in one collaboration command.
 * @param snapshot - The confirmed graph before creating the output.
 * @param toolId - The selected video-processing node.
 * @param outputId - A new identifier reserved for the video output.
 * @param edgeId - A new identifier reserved for the connection.
 * @param catalog - Current account model defaults.
 * @returns The output ID and node and edge operations.
 */
export function planVideoProcessOutput(snapshot: CanvasSnapshot, toolId: string, outputId: string, edgeId: string, catalog: ModelCatalog):
{ ids: string[]; operations: EditOperation[] } {
  const { nodes, edges } = allCanvasItems(snapshot.graph)
  const tool = nodes.find(node => node.id === toolId)
  if (!tool || tool.type !== 'videoProcessTool') throw new CollaborationError('INVALID_ARGUMENT', '视频处理节点不存在')
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(outputId) || !/^[A-Za-z0-9_-]{1,64}$/.test(edgeId) ||
    nodes.some(node => node.id === outputId) || edges.some(edge => edge.id === edgeId))
    throw new CollaborationError('INVALID_ARGUMENT', '输出节点或连线标识无效')
  const position = { ...tool.position }
  let parent = tool.parentId
  const visited = new Set([tool.id])
  while (typeof parent === 'string' && parent) {
    if (visited.has(parent)) throw new CollaborationError('INVALID_ARGUMENT', '节点分组关系无效')
    visited.add(parent)
    const group = nodes.find(node => node.id === parent)
    if (!group || group.type !== 'group') throw new CollaborationError('INVALID_ARGUMENT', '节点分组关系无效')
    position.x += group.position.x
    position.y += group.position.y
    parent = group.parentId
  }
  const width = typeof tool.width === 'number' && Number.isFinite(tool.width) && tool.width > 0 ? tool.width : 400
  position.x += width + 450
  const output = createBasicNode(snapshot, { type: 'create', nodeType: 'video', position, nodeId: outputId }, catalog)
  if (output.type !== 'createNode') throw new CollaborationError('INVALID_ARGUMENT', '无法创建视频输出')
  output.data.type = 'tool'
  const edge: EditOperation = { type: 'createEdge', edgeId, sourceNodeId: toolId, targetNodeId: outputId,
    sourceHandle: 'video_source', targetHandle: 'video_target',
    ...(snapshot.graph.virtualNodes?.some(node => node.id === toolId) ? { virtual: true } : {}), extra: {} }
  return { ids: [outputId], operations: [output, edge] }
}
