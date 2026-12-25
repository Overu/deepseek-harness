import { getCompleteMediaNodeDimensions, getMediaDimensionPolicy, resolveMediaNodeDimensions } from '@/components/canvasFlow/utils/mediaDimensions'
import { loadIntrinsicMediaDimensions } from '@/components/canvasFlow/utils/mediaDimensionLoader'
import { editableMedia, validateCanvasMaterialUrl } from './nativeMedia'
import { CollaborationError, type CanvasNode, type CanvasSnapshot, type EditOperation } from './protocol'

/** Selecting an existing image or video result as the node's displayed result. */
export type SelectResultAction = { type: 'selectResult'; id: string; url: string }

/** Plan a result selection against the confirmed node and its current revision.
 * The server owns the product array, so the selected URL must already occur there.
 * @param snapshot - Confirmed graph and revisions.
 * @param action - Node and URL selected from its results.
 * @returns A revision-checked value update, or no operation if already selected.
 */
export function planResultSelection(snapshot: CanvasSnapshot, action: SelectResultAction): EditOperation[] {
  const node = editableMedia(snapshot, action.id)
  if (node.type !== 'image' && node.type !== 'video')
    throw new CollaborationError('INVALID_ARGUMENT', '当前节点不支持选择结果')
  validateCanvasMaterialUrl(action.url)
  const product = node.data.product
  if (!Array.isArray(product) || !product.some(item => item && typeof item === 'object' && !Array.isArray(item) && item.value === action.url))
    throw new CollaborationError('INVALID_ARGUMENT', '结果已变化，请重新选择')
  const revision = snapshot.nodeRevisions[node.id]
  if (!revision) throw new CollaborationError('VERSION_CONFLICT', '节点版本缺失，请重新读取')
  if (node.data.value === action.url) return []
  // The server clears product when a changed media value belongs to an upload node.
  if (node.data.type === 'upload') throw new CollaborationError('READ_ONLY', '当前素材无法保留多结果')
  return [{ type: 'patchNode', nodeId: node.id, nodeRevision: revision, patch: { data: { value: action.url } }, removePaths: [] }]
}

/** Include the baseline display size in a result-selection command when media dimensions are available.
 * Callers must recheck the selected node, lease and revision after this asynchronous operation.
 * @param operation - Uncommitted result selection.
 * @param current - Confirmed node from the same revision.
 */
export async function sizeResultSelection(operation: EditOperation, current: CanvasNode): Promise<void> {
  if (operation.type !== 'patchNode') return
  const data = operation.patch?.data
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.value !== 'string' || !data.value) return
  const policy = getMediaDimensionPolicy(current.type)
  if (!policy) return
  const intrinsic = await loadIntrinsicMediaDimensions(policy.mediaType, data.value)
  if (!intrinsic) return
  const dimensions = resolveMediaNodeDimensions(intrinsic, policy, getCompleteMediaNodeDimensions(current))
  if (!dimensions) return
  data.dimensionMeta = { sourceValue: data.value, status: 'valid', mode: 'auto' }
  operation.patch = { ...operation.patch, ...dimensions }
}
