import { validateCanvasMaterialUrl } from './nativeMedia'
import { CollaborationError, type CanvasSnapshot, type JsonObject } from './protocol'
import { readOcr } from './toolOcr'

function source(snapshot: CanvasSnapshot, id: string): string {
  const node = snapshot.graph.nodes.find(item => item.id === id && item.type === 'textRedrawTool')
  const edges = snapshot.graph.edges.filter(edge => edge.target === id && edge.targetHandle === 'image_target')
  const image = edges.length === 1 && snapshot.graph.nodes.find(item => item.id === edges[0].source && item.type === 'image')
  if (!node || !image || typeof image.data.value !== 'string' || !image.data.value.trim())
    throw new CollaborationError('INVALID_ARGUMENT', '请连接一张输入图片')
  return validateCanvasMaterialUrl(image.data.value)
}

/** Prepare OCR on the current image without creating an output node. */
export function buildOcrInput(snapshot: CanvasSnapshot, id: string): JsonObject {
  return { imageUrlList: [source(snapshot, id)] }
}

/** Build redraw data from the confirmed OCR result. The caller supplies the output node. */
export function buildTextRedrawInput(snapshot: CanvasSnapshot, id: string): JsonObject {
  const imageUrl = source(snapshot, id)
  const node = snapshot.graph.nodes.find(item => item.id === id)!
  const raw = node.data.ocrInfo
  const info = readOcr(raw)
  if (!info?.result?.editTexts.length) throw new CollaborationError('INVALID_ARGUMENT', '请先完成文字识别')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.sourceImageUrl !== 'string' || !raw.sourceImageUrl)
    throw new CollaborationError('TOOL_INPUT_CHANGED', '无法核对旧识别结果的来源，请重新识别文字')
  if (raw.sourceImageUrl !== imageUrl)
    throw new CollaborationError('TOOL_INPUT_CHANGED', '输入图片已变化，请重新识别文字')
  const params = node.data.params && typeof node.data.params === 'object' && !Array.isArray(node.data.params) ? node.data.params : {}
  const resolution = params.resolution ?? '1K'
  if (typeof resolution !== 'string' || !['1K', '2K', '4K'].includes(resolution))
    throw new CollaborationError('INVALID_ARGUMENT', '请选择有效的输出分辨率')
  return { imageUrl, imageParams: { resolution }, editedOcrResult: {
    recTexts: info.result.recTexts, editTexts: info.result.editTexts, recPolys: info.result.recPolys ?? [],
  } }
}
