import type { CollaborationView } from '../../../src/collaboration/view'
import { CollaborationError } from '../../../src/collaboration/protocol'
import type { NativeParameterEdit } from '../../../src/collaboration/nativeParameters'
import type { GraphAction } from '../../../src/collaboration/graphActions'

/** Bind native controls to one view. A missing graph never enables a personal write.
 * @param view - The Store's resident collaboration view.
 * @returns Operations that mutate only through confirmed commands.
 */
export function nodeOperationsFor(view: CollaborationView) {
  const graph = view.graph
  function requireGraph() {
    if (!graph || view.graph !== graph || !view.getState().canEdit)
      throw new CollaborationError('READ_ONLY', '画布编辑状态已变化，请重新选择节点')
    return graph
  }
  async function apply(action: GraphAction, version: string) {
    return requireGraph().apply(action, version)
  }
  return {
    apply,
    change(id: string, edit: NativeParameterEdit) {
      if (!graph?.changeParameter || view.graph !== graph) throw new CollaborationError('READ_ONLY', '请重新选择节点')
      graph.changeParameter(id, edit)
    },
    async addNext(sourceId: string, nodeType: string, position: { x: number; y: number }) {
      await requireGraph().flushParameters?.(sourceId)
      return apply({ type: 'createTool', sourceId, nodeType, position }, requireGraph().version())
    },
    edit: (id: string) => requireGraph().edit(id),
    async copyNode(id: string) {
      return apply({ type: 'duplicate', ids: [id], offset: { x: 40, y: 40 } }, requireGraph().version())
    },
    async deleteNodes(ids: string[]) {
      return apply({ type: 'delete', ids, edgeIds: [] }, requireGraph().version())
    },
  }
}
