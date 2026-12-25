interface Member {
  id: string
  type?: string
  parentId?: unknown
}

/** Check references across ordinary and virtual collections before mounting a writable graph.
 * @param nodes - All nodes, including virtual groups.
 * @param edges - All ordinary and virtual connections.
 * @returns Whether identifiers and group ancestry resolve unambiguously.
 */
export function validCanvasTopology(nodes: Member[], edges: { id: string; source: string; target: string }[]): boolean {
  const byId = new Map(nodes.map(node => [node.id, node]))
  if (byId.has('') || byId.size !== nodes.length) return false
  const edgeIds = new Set<string>()
  for (const edge of edges) {
    if (!edge.id || edgeIds.has(edge.id) || !byId.has(edge.source) || !byId.has(edge.target)) return false
    edgeIds.add(edge.id)
  }
  const resolved = new Set<string>()
  for (const node of nodes) {
    const ancestors = new Set<string>()
    let current = node
    while (!resolved.has(current.id)) {
      if (ancestors.has(current.id)) return false
      ancestors.add(current.id)
      const parent = current.parentId
      if (parent == null || parent === '') break
      if (typeof parent !== 'string') return false
      const group = byId.get(parent)
      if (!group || group.type !== 'group') return false
      current = group
    }
    for (const id of ancestors) resolved.add(id)
  }
  return true
}
