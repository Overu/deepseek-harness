import { parseImageLayerOutput, parseImageLayerPsd } from './personalImageLayerPsd'

type DeliverySlots = {
  taskId?: string
  placeholderId: string
  outputIds: Record<string, string>
}

type DeliveryNode = { id: string; type?: string; data: Record<string, unknown> }

type PsdNodeIdentity = { nodeId: string; runId: string; taskId: string; fileUrl: string }

/** 以交付时同批保存的 product 和槽位为准，用户后来删除或替换产物节点时仍保留原顺序。 */
export function readDeliveredLayerUrls({ product }: { product?: unknown }, run: DeliverySlots, taskId: string): string[] | undefined {
  const { outputIds } = run
  if (
    !taskId ||
    run.taskId !== taskId ||
    !outputIds ||
    typeof outputIds !== 'object' ||
    Array.isArray(outputIds) ||
    !run.placeholderId ||
    outputIds[0] !== run.placeholderId ||
    !Array.isArray(product) ||
    !product.length
  ) {
    return undefined
  }
  const ids = Object.values(outputIds)
  if (ids.length !== product.length + Number(Boolean(outputIds.psd)) || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !id.trim())) {
    return undefined
  }
  const urls: string[] = []
  for (const [slot, entry] of product.entries()) {
    if (!Object.prototype.hasOwnProperty.call(outputIds, slot) || typeof entry?.value !== 'string' || !entry.value) return undefined
    urls.push(entry.value)
  }
  return urls
}

/** 只有仍归属同一运行、同一 PSD 原件的已就绪节点才能用于恢复或补写。 */
export function readBoundPsdNode(node: DeliveryNode | undefined, { nodeId, runId, taskId, fileUrl }: PsdNodeIdentity) {
  if (!node || node.id !== nodeId || node.type !== 'image' || node.data.type !== 'tool' || !taskId || !runId) return undefined
  const params = node.data.params as { layerOutput?: unknown; __psd?: unknown } | undefined
  const output = parseImageLayerOutput(params?.layerOutput)
  if (output?.slot !== 'psd' || output.state !== 'ready' || output.runId !== runId || output.taskId !== taskId) return undefined
  const psd = parseImageLayerPsd(params?.__psd ?? node.data.psd)
  return psd?.fileUrl === fileUrl && psd.taskId === taskId ? psd : undefined
}
