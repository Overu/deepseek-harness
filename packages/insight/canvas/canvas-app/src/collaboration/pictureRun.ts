import { uploadFile } from '@/services/upload/uploadFile'
import { localEditorImageInputs } from './localToolExport'
import { validateCanvasMaterialUrl } from './nativeMedia'
import { CollaborationError, type CanvasSnapshot, type JsonObject } from './protocol'
import type { ToolLease } from './specialty'

/** The mask stays in memory through pricing. Only a confirmed request can upload it. */
export type NativePictureRequest =
  | { kind: 'inpaint'; source: string; prompt: string; resolution: string; mask: Blob }
  | { kind: 'extension'; source: string; imageParam: JsonObject }

const isObject = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value)
const dimensions = (value: unknown): value is JsonObject => isObject(value) &&
  [value.width, value.height].every(side => typeof side === 'number' && Number.isSafeInteger(side) && side > 0)

function extensionParams(params: JsonObject): JsonObject {
  const { canvasSize, imageLayout, resolution, aspectRatio } = params
  const image = Array.isArray(imageLayout) && imageLayout.length === 1 && imageLayout[0]
  if (!dimensions(canvasSize) || !dimensions(image) || !Number.isSafeInteger(image.left) || !Number.isSafeInteger(image.top) ||
      typeof resolution !== 'string' || !['1K', '2K'].includes(resolution) || typeof aspectRatio !== 'string' ||
      !/^(custom|original|[1-9]\d*:[1-9]\d*)$/.test(aspectRatio))
    throw new CollaborationError('INVALID_ARGUMENT', '请重新检查扩图画布和原图位置')
  return { resolution, aspectRatio, canvasSize: { width: canvasSize.width, height: canvasSize.height },
    imageLayout: [{ left: image.left, top: image.top, width: image.width, height: image.height }] }
}

/** Rebuild input bindings from the confirmed graph, never from caller-supplied edge metadata. */
export function pictureInput(snapshot: CanvasSnapshot, id: string, request: NativePictureRequest | undefined): JsonObject {
  const node = snapshot.graph.nodes.find(item => item.id === id)
  const pins = localEditorImageInputs(snapshot, id).slice(0, 1)
  if (!request || !node || !pins.length || pins[0].url !== request.source)
    throw new CollaborationError('TOOL_INPUT_CHANGED', '输入图片或连线已变化，请重新打开编辑器')
  const source = validateCanvasMaterialUrl(request.source)
  if (request.kind === 'extension' && node.type === 'sizeAdaptTool')
    return { editorImageInputs: pins, imageUrlList: [source], imageParam: extensionParams(request.imageParam) }
  if (request.kind !== 'inpaint' || node.type !== 'imageInpaintTool' || request.mask.type !== 'image/jpeg' ||
      !request.mask.size || !request.prompt.trim() || request.prompt.length > 500 || !['1K', '2K', '4K'].includes(request.resolution))
    throw new CollaborationError('INVALID_ARGUMENT', '请检查局部重绘的蒙版、提示词与分辨率')
  return { editorImageInputs: pins, imageUrl: source, imageParam: { resolution: request.resolution } }
}

async function uploadPicture(lease: ToolLease, file: File, verify: () => void) {
  const { actorUserId, canvasId, ownerUserId } = lease.snapshot()
  const controller = new AbortController()
  const dispose = lease.subscribe(() => {
    try { verify() } catch (error) { controller.abort(error) }
  })
  try {
    verify()
    const result = await uploadFile(file, { actorUserId, canvasId, canvasOwnerId: ownerUserId, signal: controller.signal })
    verify()
    return validateCanvasMaterialUrl(result.url)
  } finally { dispose() }
}

/** Keep the original source locked while uploading a user-approved, resized layer input. */
export async function prepareLayer(lease: ToolLease, source: string, file: File): Promise<string> {
  const snapshot = lease.snapshot()
  const edges = snapshot.graph.edges.filter(edge => edge.target === lease.id && edge.targetHandle === 'image_target')
  const input = snapshot.graph.nodes.find(node => node.id === edges[0]?.source && node.type === 'image')
  if (!snapshot.graph.nodes.some(node => node.id === lease.id && node.type === 'imageLayoutTool') ||
      edges.length !== 1 || !input || input.data.value !== source || !file.size || !['image/jpeg', 'image/webp', 'image/png'].includes(file.type))
    throw new CollaborationError('TOOL_INPUT_CHANGED', '分层原图或连线已变化，请重新准备')
  validateCanvasMaterialUrl(source)
  return lease.execute([lease.id, input.id], lease.assertActive, verify => uploadPicture(lease, file, verify))
}

/** Upload only inside the original live reservation, before dispatching the priced request. */
export async function publishMask(lease: ToolLease, request: Extract<NativePictureRequest, { kind: 'inpaint' }>, verify: () => void) {
  const file = new File([request.mask], crypto.randomUUID() + '.jpg', { type: 'image/jpeg' })
  const maskImageUrl = await uploadPicture(lease, file, verify)
  return { prompt: request.prompt.trim(), imageParam: { resolution: request.resolution, maskImageUrl } }
}
