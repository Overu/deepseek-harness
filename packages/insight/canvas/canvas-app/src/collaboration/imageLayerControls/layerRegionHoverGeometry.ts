import { getImageFit } from '@/components/common/filePreview/filePreviewUtils'
import type { LayerRegionRect } from './imageLayoutParams'

const PREVIEW_AREA = 60_000
const MAX_PREVIEW_SIDE = 360
const EDGE_MARGIN = 12
const ANCHOR_GAP = 12

/**
 * 将归一化选区换算为裁剪容器内的图片尺寸与偏移，供缩略图和悬停预览共用。
 * @param rect 相对于整张原图的选区；调用方先校验坐标和最小宽高。
 * @returns 容器内整张原图的百分比尺寸和偏移，使选区左上角对齐容器原点。
 */
export function getLayerRegionCropStyle(rect: LayerRegionRect) {
  return {
    width: `${100 / rect.width}%`,
    height: `${100 / rect.height}%`,
    left: `${(-100 * rect.x) / rect.width}%`,
    top: `${(-100 * rect.y) / rect.height}%`,
  }
}

/**
 * 以标签的视口坐标定位浮层，优先放在上方，空间不足时翻转或按选区比例缩小。
 * @param anchor 触发悬停的标签，使用它所在文档的视口和边界。
 * @param rect 相对于整张原图的选区。
 * @param sourceSize 与该选区同源的原图自然尺寸，用于计算裁剪宽高比。
 * @returns 固定浮层所需的 CSS 像素位置和尺寸。标签不可见或视口空间不足时返回 null。
 */
export function getLayerRegionPreviewLayout(anchor: HTMLElement, rect: LayerRegionRect, sourceSize: { width: number; height: number }) {
  const win = anchor.ownerDocument.defaultView
  if (!win || sourceSize.width <= 0 || sourceSize.height <= 0) return null

  const ratio = (sourceSize.width * rect.width) / (sourceSize.height * rect.height)
  if (!Number.isFinite(ratio) || ratio <= 0) return null

  const viewport = win.visualViewport
  const viewportLeft = viewport?.offsetLeft ?? 0
  const viewportTop = viewport?.offsetTop ?? 0
  const viewportWidth = viewport?.width ?? win.innerWidth
  const viewportHeight = viewport?.height ?? win.innerHeight
  const viewportRight = viewportLeft + viewportWidth
  const viewportBottom = viewportTop + viewportHeight
  const anchorRect = anchor.getBoundingClientRect()
  if (
    anchorRect.right <= viewportLeft ||
    anchorRect.left >= viewportRight ||
    anchorRect.bottom <= viewportTop ||
    anchorRect.top >= viewportBottom
  )
    return null
  const maxWidth = Math.min(MAX_PREVIEW_SIDE, viewportWidth - 56)
  const maxHeight = Math.min(MAX_PREVIEW_SIDE, viewportHeight * 0.6)
  const spaceAbove = anchorRect.top - viewportTop - EDGE_MARGIN - ANCHOR_GAP
  const spaceBelow = viewportBottom - anchorRect.bottom - EDGE_MARGIN - ANCHOR_GAP
  if (maxWidth < 1 || Math.max(spaceAbove, spaceBelow) < 1) return null

  // 沿用参考对话预览的目标视觉面积，宽高使用同一缩放比例。
  const idealWidth = Math.sqrt(PREVIEW_AREA * ratio)
  const idealHeight = Math.sqrt(PREVIEW_AREA / ratio)
  const preferred = getImageFit(maxWidth, maxHeight, idealWidth, idealHeight)
  const above = spaceAbove >= preferred.height || (spaceBelow < preferred.height && spaceAbove >= spaceBelow)
  const { width, height } = getImageFit(maxWidth, Math.min(maxHeight, above ? spaceAbove : spaceBelow), idealWidth, idealHeight)
  if (width < 1 || height < 1) return null

  return {
    left: Math.min(Math.max(viewportLeft + EDGE_MARGIN, anchorRect.left), viewportRight - EDGE_MARGIN - width),
    top: above ? anchorRect.top - ANCHOR_GAP - height : anchorRect.bottom + ANCHOR_GAP,
    width,
    height,
  }
}
