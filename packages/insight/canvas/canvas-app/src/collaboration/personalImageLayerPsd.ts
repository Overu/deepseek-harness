/** 分层产物登记成功后通知正在观察该事件的资产图片列表重新读取。 */
export const IMAGE_LAYER_ASSETS_UPDATED = 'image-layer-assets-updated'

/** PSD 图集中的独立 PNG。槽位来自分层任务，不能用过滤后的数组下标重排。 */
export interface ImageLayerPsdPreviewLayer {
  slot: number
  url: string
}

/** 保存于画布节点或资产来源中的 PSD 信息。fileUrl 下载原件，coverUrl 用于图片预览和输入。 */
export interface ImageLayerPsdMetadata {
  version: 1
  fileUrl: string
  coverUrl?: string
  taskId: string
  width?: number
  height?: number
  layerCount?: number
  previewLayers?: ImageLayerPsdPreviewLayer[]
}

/** 保存于产物节点的运行与槽位标记。taskId 在建单受理前可以缺省。 */
export interface ImageLayerOutput {
  runId: string
  taskId?: string
  slot: number | 'psd'
  state: 'loading' | 'ready' | 'failed'
  message?: string
}

const isHttpUrl = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  try {
    const { protocol, hostname, username, password } = new URL(value)
    return Boolean(hostname) && !username && !password && (protocol === 'https:' || protocol === 'http:')
  } catch {
    return false
  }
}

const isPsdUrl = (value?: string) => typeof value === 'string' && /\.psd$/i.test(value.split(/[?#]/, 1)[0])

const positiveInteger = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined)

/** 保留原顺序、原始签名和合法槽位。异常预览项只影响该槽，不会阻断原件或封面。 */
function parsePreviewLayers(value: unknown, fileUrl: string): ImageLayerPsdPreviewLayer[] | undefined {
  if (!Array.isArray(value)) return undefined
  const seen = new Set<number>()
  const layers: ImageLayerPsdPreviewLayer[] = []
  for (const layer of value) {
    if (!layer || typeof layer !== 'object') continue
    const { slot, url } = layer as Partial<ImageLayerPsdPreviewLayer>
    if (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0 || seen.has(slot)) continue
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || url === fileUrl || isPsdUrl(url)) continue
    try {
      const { hostname, username, password } = new URL(url)
      if (!hostname || username || password) continue
    } catch {
      continue
    }
    seen.add(slot)
    layers.push({ slot, url })
  }
  return layers.length ? layers : undefined
}

/**
 * 校验持久化的 PSD 信息，确保合成封面与原件地址独立。
 * @param value 从画布或素材详情读取的未验证记录。
 * @returns 满足地址和任务 ID 约束的第 1 版元数据，校验不通过时返回 undefined。
 */
export function parseImageLayerPsd(value: unknown): ImageLayerPsdMetadata | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { version, fileUrl, coverUrl, taskId, width, height, layerCount, previewLayers } = value as Partial<ImageLayerPsdMetadata>
  if (version !== 1 || !isHttpUrl(fileUrl) || (coverUrl !== undefined && (!isHttpUrl(coverUrl) || coverUrl === fileUrl || isPsdUrl(coverUrl))) || typeof taskId !== 'string' || !taskId.trim()) return undefined
  const validLayers = parsePreviewLayers(previewLayers, fileUrl)
  return {
    version,
    fileUrl,
    coverUrl,
    taskId,
    width: positiveInteger(width),
    height: positiveInteger(height),
    layerCount: positiveInteger(layerCount),
    ...(validLayers ? { previewLayers: validLayers } : {}),
  }
}

/** 解析产物节点的状态与槽位。只有确认标记有效后，调用方才采用分层的加载或失败状态。 */
export function parseImageLayerOutput(value: unknown): ImageLayerOutput | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { runId, taskId, slot, state, message } = value as Partial<ImageLayerOutput>
  if (typeof runId !== 'string' || !runId || (slot !== 'psd' && (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0))) return undefined
  if (state !== 'loading' && state !== 'ready' && state !== 'failed') return undefined
  return { runId, taskId: typeof taskId === 'string' ? taskId : undefined, slot, state, message: typeof message === 'string' ? message : undefined }
}

/** 依据 PSD 格式字段或 URL 文件后缀识别原件。签名查询串和片段不参与后缀判断。 */
export function isImageLayerPsdAsset(asset: { fileFormat?: string; fileUrl?: string }): boolean {
  return (typeof asset.fileFormat === 'string' && asset.fileFormat.trim().toLowerCase() === 'psd') || isPsdUrl(asset.fileUrl)
}
