import type { Edge, EdgeChange, Node, NodeChange } from '@xyflow/react'

/** Only an explicit editable flag restricts editing of older canvas nodes. */
export function isNodeEditProtected(node: object | undefined): boolean {
  return !!node && 'editable' in node && node.editable === false
}

/** Include protected edge endpoints and every ancestor in the deletion restriction. */
export function getNonDeletableNodeIds(nodes: Node[], edges: Edge[]): Set<string> {
  const ids = new Set(nodes.filter(node => node.deletable === false).map(node => node.id))
  for (const edge of edges) if (edge.deletable === false) {
    ids.add(edge.source)
    ids.add(edge.target)
  }
  const parents = new Map(nodes.map(node => [node.id, node.parentId]))
  for (const id of ids) {
    const parent = parents.get(id)
    if (parent) ids.add(parent)
  }
  return ids
}

/** Filter user gestures before either local projection or persistence. */
export function filterProtectedNodeChanges(changes: NodeChange[], nodes: Node[], edges: Edge[]): NodeChange[] {
  const protectedIds = getNonDeletableNodeIds(nodes, edges)
  const byId = new Map(nodes.map(node => [node.id, node]))
  return changes.filter((change) => {
    if (change.type === 'remove') return !protectedIds.has(change.id)
    if (change.type === 'position' || change.type === 'replace' ||
      (change.type === 'dimensions' && change.resizing !== undefined))
      return !isNodeEditProtected(byId.get(change.id))
    return true
  })
}

/** Keep protected edges visible when a user requests deletion or replacement. */
export function filterProtectedEdgeChanges(changes: EdgeChange[], edges: Edge[]): EdgeChange[] {
  const protectedIds = new Set(edges.filter(edge => edge.deletable === false).map(edge => edge.id))
  return changes.filter(change => change.type !== 'remove' && change.type !== 'replace' || !protectedIds.has(change.id))
}
