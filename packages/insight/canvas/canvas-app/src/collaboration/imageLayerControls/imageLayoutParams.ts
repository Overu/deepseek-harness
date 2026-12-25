type JSONContent = { type?: string; attrs?: Record<string, unknown>; content?: JSONContent[]; text?: string }

export const IMAGE_LAYERING_MODEL_ID = 'decompose-1.0-flash'
export const IMAGE_LAYERING_MODE = 'PROMPT_LAYERING'
/** 最终序列化 prompt 的 UTF-16 长度上限，包含选区说明；等于上限允许发送。 */
export const IMAGE_LAYERING_MAX_PROMPT_LENGTH = 8000
/** 分层业务当前传给预处理函数的短边阈值；与函数实现、后端档位协议分别维护。 */
export const IMAGE_LAYERING_MAX_SHORT_SIDE = 4320
export const PROMPT_LAYERING_NUM_LAYERS = 8
export const MAX_LAYER_REGIONS = 16
export const MIN_LAYER_REGION_SIZE = 0.005

const SOURCE_READ_TIMEOUT_MS = 10000
/** 分层模型按后端短边上限匹配档位。此表只保存协议键，实际赛点由订单接口返回。 */
const IMAGE_LAYERING_RESOLUTION_TIERS = [
  { maxShortSidePx: 720, resolution: '1K-' },
  { maxShortSidePx: 1080, resolution: '1K' },
  { maxShortSidePx: 1440, resolution: '1.5K' },
  { maxShortSidePx: 2160, resolution: '2K' },
  { maxShortSidePx: 2880, resolution: '3K' },
  { maxShortSidePx: 4320, resolution: '4K' },
] as const

export type ImageLayeringResolution = (typeof IMAGE_LAYERING_RESOLUTION_TIERS)[number]['resolution']

export interface ImageLayeringSource {
  sourceImage: string
  width: number
  height: number
  shortside: number
}

export interface ImageLayeringInputSnapshot {
  modelId: typeof IMAGE_LAYERING_MODEL_ID
  mode: typeof IMAGE_LAYERING_MODE
  sourceImage: string
  shortside: number
  resolution: ImageLayeringResolution
  numLayers: typeof PROMPT_LAYERING_NUM_LAYERS
}

/** 协作报价与建单共用参数，只有正式建单额外绑定一个已保存的输出节点。 */
export function buildSharedImageLayerInput(nodeId: string, snapshot: ImageLayeringInputSnapshot, prompt: string) {
  return {
    nodeId,
    type: 'IMAGE_LAYERING',
    data: {
      layerDeliveryVersion: 1,
      modelId: snapshot.modelId,
      mode: snapshot.mode,
      imageUrlList: [snapshot.sourceImage],
      resolution: snapshot.resolution,
      imageParam: { shortside: snapshot.shortside, numLayers: snapshot.numLayers },
      prompt,
    },
  }
}

export interface LayerRegionRect {
  x: number
  y: number
  width: number
  height: number
}

export interface LayerRegion {
  id: string
  rect: LayerRegionRect
}

type LayerImageSize = { width: number; height: number }
type LayerImageRect = LayerImageSize & { left: number; top: number }

/**
 * 计算 object-contain 实际绘制的区域，供选框把视口坐标换算为原图比例。
 * @param container 容器在视口中的位置及尺寸。
 * @param dimensions 原图像素宽高。
 * @returns 去掉横向或纵向留白后的视口矩形。任一尺寸非正时返回 undefined。
 */
export function getLayerImageRect(container: LayerImageRect, dimensions: LayerImageSize): LayerImageRect | undefined {
  if (container.width <= 0 || container.height <= 0 || dimensions.width <= 0 || dimensions.height <= 0) return undefined
  const scale = Math.min(container.width / dimensions.width, container.height / dimensions.height)
  const width = dimensions.width * scale
  const height = dimensions.height * scale
  return { width, height, left: container.left + (container.width - width) / 2, top: container.top + (container.height - height) / 2 }
}

export type LayerPromptDoc = JSONContent

/** 画布局部更新中写入节点 params.layerPrompt 的分层文档。 */
export interface ImageLayerPrompt {
  /** 持久化格式版本。 */
  version: 1
  /** 文档及全部选区绑定的有效图像地址，也是预览、尺寸报价和建单使用的地址。 */
  sourceImage: string
  /** 预处理前的上游完整地址；缺省时按旧版直接入图文档处理。 */
  inputSourceImage?: string
  /** 保存文档时实际连接的图片节点，用于识别跨刷新后的同节点换图。 */
  inputNodeId?: string
  /** 本轮图像接入标记。同图重新连线也需要不同的绑定，旧文档可缺省。 */
  inputConnectionId?: string
  /** 当前图片节点已消费的换材 ID。已知上游但没有 ID 时表示换材前的基线。 */
  inputFileChangeId?: string
  /** 生成此有效图像时调用方指定的短边阈值。 */
  maxShortSide?: number
  /** 已完成短边检测和必要缩放的有效图像及其实际像素尺寸；与 URL、来源和阈值一并保存确认后可跨刷新复用。缺省按旧记录首次准备。 */
  sourcePreparation?: { status: 'ready'; width: number; height: number }
  /** ProseMirror JSON。普通文字和带稳定 ID、归一化坐标的 layerRegion 标签按编辑顺序存放。 */
  doc: LayerPromptDoc
}

export interface ImageLayoutParams {
  layerPrompt?: ImageLayerPrompt
  prompt?: string
}

/**
 * 从实际发送的原图读取尺寸。读取失败或超时后允许重试。
 * @param rawUrl 建单与上游连线核对时使用的完整原图地址。
 * @returns 原图地址、整数像素宽高和短边。地址缺失、尺寸无效或请求超时时拒绝。
 */
export function readImageLayeringSource(rawUrl: string): Promise<ImageLayeringSource> {
  if (!rawUrl) return Promise.reject(new Error('请先连接一张输入图片'))

  let timeout: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error('读取原图尺寸超时')), SOURCE_READ_TIMEOUT_MS)
  })
  const reading = Promise.race([import('@/routes/editor/core/utils/imageUtils').then(({ getImageDimension }) => getImageDimension(rawUrl)), deadline])
    .catch((error) => {
      throw error instanceof Error ? error : new Error('无法读取原图尺寸')
    })
    .then(({ width, height }) => {
      if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
        throw new Error('原图尺寸无效')
      }
      return { sourceImage: rawUrl, width, height, shortside: Math.min(width, height) }
    })
    .finally(() => {
      clearTimeout(timeout)
    })
  return reading
}

/**
 * 查找报价和建单共用的分辨率协议键。
 * @param modelId 当前分层模型 ID。
 * @param shortSidePx 原图短边，单位为像素。
 * @returns 首个上限覆盖短边的档位。模型不匹配或短边超出支持区间时返回 undefined。
 */
export function resolveImageLayeringTier(modelId: string, shortSidePx: number): ImageLayeringResolution | undefined {
  if (modelId !== IMAGE_LAYERING_MODEL_ID || !Number.isInteger(shortSidePx) || shortSidePx < 1) return undefined
  return IMAGE_LAYERING_RESOLUTION_TIERS.find(tier => shortSidePx <= tier.maxShortSidePx)?.resolution
}

/**
 * 从原图尺寸构造一次报价和建单共用的参数快照。
 * @param source 与当前入图地址相符的测量结果，由调用方核对地址。
 * @returns 固定模型、模式、层数和映射档位。尺寸与短边不一致或无档位时返回 undefined。
 */
export function getImageLayeringInput(source: ImageLayeringSource): ImageLayeringInputSnapshot | undefined {
  const { sourceImage, width, height, shortside } = source
  if (
    !sourceImage ||
    !Number.isInteger(width) ||
    width < 1 ||
    !Number.isInteger(height) ||
    height < 1 ||
    shortside !== Math.min(width, height)
  )
    return undefined
  const resolution = resolveImageLayeringTier(IMAGE_LAYERING_MODEL_ID, shortside)
  if (!resolution) return undefined
  return {
    modelId: IMAGE_LAYERING_MODEL_ID,
    mode: IMAGE_LAYERING_MODE,
    sourceImage,
    shortside,
    resolution,
    numLayers: PROMPT_LAYERING_NUM_LAYERS,
  }
}

/**
 * 将历史节点保存的纯文本转换为当前编辑器可恢复的文档。
 * @param text - 旧提示词，默认为空字符串。
 * @returns 由段落和文本节点构成的文档，保留原有换行。
 */
export function createLayerPromptDoc(text = ''): LayerPromptDoc {
  return {
    type: 'doc',
    content: text.split('\n').map(line => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : undefined })),
  }
}

/**
 * 入图断开或替换后移除原图的全部结构化引用，保留正文和用户留出的空段。
 * @param doc - 当前文档，可能含有同一选区的多个引用。
 * @returns 去除选区标签后的新文档。普通文字中的选区编号原样保留。
 */
export function resetLayerPromptRegions(doc: LayerPromptDoc): LayerPromptDoc {
  const content = doc.content?.filter((node, index) => {
    if (node.type === 'layerRegion') return false
    // 隐藏的纯选区段只登记原图坐标，换图后连同该段清理，避免留下多余的可见换行。
    return !(
      doc.type === 'doc' &&
      index > 0 &&
      node.type === 'paragraph' &&
      node.content?.length &&
      node.content.every(child => child.type === 'layerRegion' && readLayerRegion(child))
    )
  })
  return { ...doc, content: content?.map(resetLayerPromptRegions) }
}

/** 校验从编辑器或画布快照读到的归一化选框。允许浮点运算在边界上的舍入误差。 */
export function isLayerRegionRect(value: unknown): value is LayerRegionRect {
  if (!value || typeof value !== 'object') return false
  const { x, y, width, height } = value as LayerRegionRect
  const epsilon = Number.EPSILON
  return (
    [x, y, width, height].every(Number.isFinite) &&
    x >= 0 &&
    y >= 0 &&
    width + epsilon >= MIN_LAYER_REGION_SIZE &&
    height + epsilon >= MIN_LAYER_REGION_SIZE &&
    x + width <= 1 + epsilon &&
    y + height <= 1 + epsilon
  )
}

function readLayerRegion(node: JSONContent): LayerRegion | undefined {
  const id: unknown = node.attrs?.id
  const rect: unknown = node.attrs?.rect
  if (typeof id !== 'string' || !id || !isLayerRegionRect(rect)) return undefined
  return { id, rect }
}

function sameRect(left: LayerRegionRect, right: LayerRegionRect): boolean {
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height
}

/**
 * 提取文档的有效选区，供覆盖层定位和保存流程判断坐标或顺序是否变化。
 * @param doc - 当前提示词编辑器或已保存节点提供的完整文档。
 * @returns 按标签首次出现的顺序排列的选区。相同 ID 保留第一次有效引用。
 */
export function getLayerRegions(doc: LayerPromptDoc): LayerRegion[] {
  const regions = new Map<string, LayerRegion>()
  const visit = (node: JSONContent) => {
    if (node.type === 'layerRegion') {
      const region = readLayerRegion(node)
      if (region && !regions.has(region.id)) regions.set(region.id, region)
    }
    node.content?.forEach(visit)
  }
  visit(doc)
  return [...regions.values()]
}

/**
 * 将编辑器文档转换为建单的 prompt 字符串。只有结构化标签会生成 0–1000 的原图坐标说明。
 * @param doc 含普通文字和选区标签的编辑器文档。
 * @returns 文本提示词，坐标按 `<bbox> left top right bottom <bbox>` 输出（首尾使用相同标记、整数以空格分隔）。空白文档返回空串。无效坐标、同 ID 坐标冲突或选区超限时抛错。
 */
export function serializeImageLayeringPrompt(doc: LayerPromptDoc): string {
  const regions = new Map<string, { ordinal: number; rect: LayerRegionRect }>()
  const serialize = (node: JSONContent): string => {
    if (node.type === 'text') return node.text ?? ''
    if (node.type === 'hardBreak') return '\n'
    if (node.type === 'layerRegion') {
      const region = readLayerRegion(node)
      if (!region) throw new Error('选区坐标无效，请删除对应选区后重新框选')
      const existing = regions.get(region.id)
      if (existing) {
        if (!sameRect(existing.rect, region.rect)) throw new Error('同一选区的坐标不一致，请删除后重新框选')
        return `选区${existing.ordinal}`
      }
      if (regions.size >= MAX_LAYER_REGIONS) throw new Error(`最多可框选 ${MAX_LAYER_REGIONS} 个选区`)
      const ordinal = regions.size + 1
      regions.set(region.id, { ordinal, rect: region.rect })
      return `选区${ordinal}`
    }
    return (node.content ?? []).map(serialize).join(node.type === 'doc' ? '\n' : '')
  }

  const text = serialize(doc)
  if (!regions.size) return text.trim() ? text : ''

  const geometry = [...regions.values()].map(({ ordinal, rect: { x, y, width, height } }) => {
    const coords = [x, y, x + width, y + height].map(value => Math.min(1000, Math.round(value * 1000)))
    const center = x + width / 2
    const side = center < 0.33 ? '左侧' : center > 0.67 ? '右侧' : '中部'
    return `选区${ordinal}：原图归一化坐标<bbox> ${coords.join(' ')} <bbox>（左、上、右、下，范围0至1000），位于画面${side}的对象`
  })
  return [
    text,
    `请将以下选区指向的完整主体分别拆为独立透明图层，保留原始构图并补全遮挡区域；选框仅用于定位，不要将选框线画入结果。${geometry.join('；')}。其余内容保留在底图中。`,
  ].join('\n')
}
