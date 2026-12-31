/** An image saved as part of a PSD output on the same canvas node. */
export interface CanvasPsdLayer {
  slot: number
  url: string
}

/** Previewable parts of a PSD output bound to the node's saved task. */
export interface CanvasNodePsdPreview {
  fileUrl: string
  coverUrl?: string
  previewLayers: CanvasPsdLayer[]
}

function httpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !!url.hostname && !url.username && !url.password
  } catch {
    return false
  }
}

function isPsdUrl(value: string): boolean {
  return /\.psd$/i.test(value.split(/[?#]/, 1)[0])
}

/** Check whether an image is a ready output of a saved image-layering task.
 * @param data - Data saved on the image node.
 * @returns Whether the node contains a ready image-layering output.
 */
export function isCanvasImageLayerOutput(data: { type?: unknown; params?: unknown }): boolean {
  if (data.type !== 'tool' || !data.params || typeof data.params !== 'object') return false
  const output = (data.params as Record<string, unknown>).layerOutput
  if (!output || typeof output !== 'object') return false
  const { slot, state, runId, taskId } = output as Record<string, unknown>
  return state === 'ready' && typeof runId === 'string' && !!runId && typeof taskId === 'string' && !!taskId &&
    (slot === 'psd' || typeof slot === 'number' && Number.isSafeInteger(slot) && slot >= 0)
}

/**
 * Reads the saved PSD output on this node and rejects stale task or value associations.
 * @param data Node data read from the current canvas.
 * @returns The matching PSD preview or undefined when its identity is incomplete.
 */
export function readCanvasNodePsdPreview(data: {
  type?: unknown
  value?: unknown
  params?: unknown
  psd?: unknown
}): CanvasNodePsdPreview | undefined {
  if (data.type !== 'tool' || !data.params || typeof data.params !== 'object') return undefined
  const params = data.params as Record<string, unknown>
  if (!params.layerOutput || typeof params.layerOutput !== 'object') return undefined
  const output = params.layerOutput as Record<string, unknown>
  if (output.slot !== 'psd' || output.state !== 'ready' || typeof output.runId !== 'string' || !output.runId || typeof output.taskId !== 'string' || !output.taskId) return undefined
  const saved = params.__psd ?? data.psd
  if (!saved || typeof saved !== 'object') return undefined
  const metadata = saved as Record<string, unknown>
  if (metadata.version !== 1 || metadata.taskId !== output.taskId || !httpUrl(metadata.fileUrl)) return undefined
  const fileUrl = metadata.fileUrl
  const coverUrl =
    httpUrl(metadata.coverUrl) && metadata.coverUrl !== fileUrl && !isPsdUrl(metadata.coverUrl)
      ? metadata.coverUrl
      : undefined
  // Shared delivery stores an empty value when the result has no cover.
  const sharedWithoutCover = data.value === '' && metadata.coverUrl === undefined && metadata.layerDeliveryVersion === 1
  if (data.value !== fileUrl && (!coverUrl || data.value !== coverUrl) && !sharedWithoutCover) return undefined
  const previewLayers: CanvasPsdLayer[] = []
  const slots = new Set<number>()
  if (Array.isArray(metadata.previewLayers)) {
    for (const item of metadata.previewLayers) {
      if (!item || typeof item !== 'object') continue
      const { slot, url } = item as Record<string, unknown>
      if (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0 || slots.has(slot) || !httpUrl(url) || url === fileUrl || isPsdUrl(url)) continue
      slots.add(slot)
      previewLayers.push({ slot, url })
    }
  }
  return { fileUrl, coverUrl, previewLayers }
}

/**
 * Identifies GIF media using the saved URL, including URLs with query parameters.
 * @param value Saved media URL.
 * @returns Whether the path ends in .gif.
 */
export function isCanvasGifUrl(value: unknown): boolean {
  return typeof value === 'string' && /\.gif$/i.test(value.split(/[?#]/, 1)[0])
}
