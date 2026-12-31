import type { CanvasGraph, CanvasSnapshot, Decimal, EditOperation } from './protocol'

/** 编辑、撤销和分组校验需要所有画布对象，执行输入仍从快照的真实集合读取。 */
export function allCanvasItems(graph: CanvasGraph) {
  return {
    nodes: graph.virtualNodes?.length ? [...graph.nodes, ...graph.virtualNodes] : graph.nodes,
    edges: graph.virtualEdges?.length ? [...graph.edges, ...graph.virtualEdges] : graph.edges,
  }
}

export function findCanvasNode(graph: CanvasGraph | undefined, id: string) {
  return graph?.nodes.find(node => node.id === id) ?? graph?.virtualNodes?.find(node => node.id === id)
}

export function descendants(snapshot: CanvasSnapshot, root: string): string[] {
  const ids = new Set([root])
  const { nodes } = allCanvasItems(snapshot.graph)
  let changed = true
  while (changed) {
    changed = false
    for (const node of nodes) {
      if (typeof node.parentId === 'string' && ids.has(node.parentId) && !ids.has(node.id)) {
        ids.add(node.id)
        changed = true
      }
    }
  }
  return [...ids]
}

/** Mirrors the protocol's closure requirement; the server still computes it authoritatively. */
export function groupRevisions(snapshot: CanvasSnapshot, operations: EditOperation[]): Record<string, Decimal> {
  const { nodes } = allCanvasItems(snapshot.graph)
  const groups = new Set<string>()
  const affected = new Set<string>()
  for (const operation of operations) {
    if (operation.type === 'reorderEdges') affected.add(operation.targetNodeId)
    if (operation.type === 'createNode' && typeof operation.extra?.parentId === 'string' && operation.extra.parentId) groups.add(operation.extra.parentId)
    if (operation.type !== 'patchNode' && operation.type !== 'deleteNode') continue
    affected.add(operation.nodeId)
    const node = nodes.find(item => item.id === operation.nodeId)
    if (!node) continue
    const changesParent = operation.type === 'patchNode' && ((operation.patch && Object.hasOwn(operation.patch, 'parentId')) || operation.removePaths?.includes('/parentId'))
    if (operation.type === 'deleteNode' || changesParent) {
      if (node.type === 'group') groups.add(node.id)
      if (typeof node.parentId === 'string' && node.parentId) groups.add(node.parentId)
    }
    if (operation.type === 'patchNode' && typeof operation.patch?.parentId === 'string' && operation.patch.parentId) groups.add(operation.patch.parentId)
  }
  if (!groups.size) return {}
  for (const id of groups) if (snapshot.nodeRevisions[id] !== undefined) for (const child of descendants(snapshot, id)) affected.add(child)
  return Object.fromEntries([...affected].map(id => [id, snapshot.nodeRevisions[id]]))
}

/**
 * The server checks leases for node operations only. An empty patch checks an
 * existing endpoint in the same transaction without advancing its revision.
 */
export function protectEdgeEndpoints(snapshot: CanvasSnapshot, operations: EditOperation[]): EditOperation[] {
  const endpoints = new Set<string>()
  const touched = new Set<string>()
  const removedEdges = new Set<string>()
  const removedNodes = new Set<string>()
  for (const op of operations) {
    if (op.type === 'createEdge') {
      endpoints.add(op.sourceNodeId)
      endpoints.add(op.targetNodeId)
    }
    if (op.type === 'deleteEdge') removedEdges.add(op.edgeId)
    if (op.type === 'deleteNode') removedNodes.add(op.nodeId)
    if (op.type === 'patchNode' || op.type === 'deleteNode' || op.type === 'createNode') touched.add(op.nodeId)
  }
  if (removedEdges.size || removedNodes.size) {
    for (const edge of allCanvasItems(snapshot.graph).edges) {
      if (!removedEdges.has(edge.id) && !removedNodes.has(edge.source) && !removedNodes.has(edge.target)) continue
      endpoints.add(edge.source)
      endpoints.add(edge.target)
    }
  }
  const guards: EditOperation[] = []
  for (const id of endpoints) {
    if (!touched.has(id)) guards.push({ type: 'patchNode', nodeId: id, nodeRevision: snapshot.nodeRevisions[id], patch: {}, removePaths: [] })
  }
  return [...guards, ...operations]
}

/** Pin local exports to the original sources. A same-order operation also checks all incoming edge revisions. */
export function protectToolInputs(snapshot: CanvasSnapshot, id: string, operations: EditOperation[]): EditOperation[] {
  const incoming = snapshot.graph.edges.filter(edge => edge.target === id)
  if (!incoming.length) return operations
  const sources = new Set(incoming.map(edge => edge.source))
  sources.delete(id)
  const checks = Array.from(sources, nodeId => ({
    type: 'patchNode' as const, nodeId, nodeRevision: snapshot.nodeRevisions[nodeId], patch: {}, removePaths: [],
  }))
  const edgeIds = incoming.map(edge => edge.id)
  return [{ type: 'reorderEdges', targetNodeId: id, edgeIds,
    expectedEdgeRevisions: Object.fromEntries(edgeIds.map(edge => [edge, snapshot.edgeRevisions[edge]])) },
  ...checks, ...operations]
}
