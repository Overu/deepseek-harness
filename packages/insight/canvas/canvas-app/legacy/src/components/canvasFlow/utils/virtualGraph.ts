import type { Edge, Node } from '@xyflow/react'
import { stripImageNodeTempFile } from './imageNodePersistence'

/** 保存时分开存放，编辑时合并并沿用原生节点与连线。 */
export interface CanvasGraph {
  nodes: Node[]
  edges: Edge[]
  virtualNodes?: Node[]
  virtualEdges?: Edge[]
}

export const isVirtualNode = (node?: Node) => node?.data?.virtual === true
export const isVirtualEdge = (edge: Edge) => edge.data?.virtual === true

export function stripVirtualMarker<T extends { data?: Record<string, unknown> }>(element: T): T {
  if (!element.data || element.data.virtual !== true) return element
  const data = { ...element.data }
  delete data.virtual
  return { ...element, data }
}

function withEdgeVirtuality(edge: Edge, virtual: boolean): Edge {
  if (!virtual) return stripVirtualMarker(edge)
  return isVirtualEdge(edge) ? edge : { ...edge, data: { ...edge.data, virtual: true } }
}

/** 用户新建或重连按当前端点判断，不继承原边的虚拟属性。 */
export function classifyCanvasEdge(edge: Edge, nodes: Node[], preserveVirtual = false): Edge {
  const virtual =
    (preserveVirtual && isVirtualEdge(edge)) ||
    nodes.some(node => isVirtualNode(node) && (node.id === edge.source || node.id === edge.target))
  return withEdgeVirtuality(edge, virtual)
}

export function restoreCanvasGraph(graph: CanvasGraph): { nodes: Node[]; edges: Edge[] } {
  const loadedNodes = graph.nodes.map(node => node.type === 'image' && node.data.tempFile && !(typeof File !== 'undefined' && node.data.tempFile instanceof File) ? stripImageNodeTempFile(node) : node)
  const virtualNodes = (graph.virtualNodes || []).map(node => node.type === 'image' && node.data.tempFile && !(typeof File !== 'undefined' && node.data.tempFile instanceof File) ? stripImageNodeTempFile(node) : node)
  const virtualEdges = graph.virtualEdges || []
  const nodes = virtualNodes.length
    ? [...loadedNodes, ...virtualNodes.map(node => ({ ...node, data: { ...node.data, virtual: true } }))]
    : loadedNodes
  const ids = new Set<string>()
  for (const node of nodes) {
    if (ids.has(node.id)) throw new Error('画布节点 ID 重复：' + node.id)
    ids.add(node.id)
  }
  const edges = [...graph.edges, ...virtualEdges.map(edge => ({ ...edge, data: { ...edge.data, virtual: true } }))]
  const edgeIds = new Set<string>()
  for (const edge of edges) {
    if (edgeIds.has(edge.id)) throw new Error('画布连线 ID 重复：' + edge.id)
    edgeIds.add(edge.id)
  }
  const virtualIds = new Set(nodes.filter(isVirtualNode).map(node => node.id))
  return {
    nodes,
    edges: edges.map(edge =>
      withEdgeVirtuality(edge, isVirtualEdge(edge) || virtualIds.has(edge.source) || virtualIds.has(edge.target)),
    ),
  }
}

export function serializeCanvasGraph(nodes: Node[], edges: Edge[]): CanvasGraph {
  const virtualNodes = nodes.filter(isVirtualNode).map(stripVirtualMarker)
  const classifiedEdges = edges.map(edge => classifyCanvasEdge(edge, nodes, true))
  const virtualEdges = classifiedEdges.filter(isVirtualEdge).map(stripVirtualMarker)
  return {
    nodes: virtualNodes.length ? nodes.filter(node => !isVirtualNode(node)) : nodes,
    edges: virtualEdges.length ? classifiedEdges.filter(edge => !isVirtualEdge(edge)) : edges,
    virtualNodes,
    virtualEdges,
  }
}

/** 为上游计算和模型执行投影画布图，移除虚拟引用与只供编辑使用的素材记录。 */
export function getCanvasExecutionGraph(nodes: Node[], edges: Edge[]): { nodes: Node[]; edges: Edge[] } {
  const virtualIds = new Set(nodes.filter(isVirtualNode).map(node => node.id))
  const executionNodes = nodes
    .filter(node => !isVirtualNode(node))
    .map((node) => {
      const params = node.data.params
      const hasImageFileChange = node.type === 'image' && params && typeof params === 'object' && 'imageFileChange' in params
      if (!hasImageFileChange && !('psdCoverAssetRef' in node) && !('editable' in node) && !('showRunButton' in node)) return node
      const executionNode: Node & { psdCoverAssetRef?: unknown; editable?: boolean; showRunButton?: boolean } = { ...node }
      delete executionNode.psdCoverAssetRef
      delete executionNode.editable
      delete executionNode.showRunButton
      if (hasImageFileChange) {
        const executionParams = { ...params } as Record<string, unknown>
        delete executionParams.imageFileChange
        executionNode.data = { ...node.data, params: executionParams }
      }
      return executionNode
    })
  return {
    nodes: executionNodes,
    edges: edges.filter(edge => !isVirtualEdge(edge) && !virtualIds.has(edge.source) && !virtualIds.has(edge.target)),
  }
}
