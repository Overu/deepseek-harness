import isEqual from 'lodash-es/isEqual'
import { buildSharedImageLayerInput, createLayerPromptDoc, getImageLayeringInput, serializeImageLayeringPrompt, IMAGE_LAYERING_MAX_PROMPT_LENGTH, IMAGE_LAYERING_MAX_SHORT_SIDE, type LayerPromptDoc } from './imageLayerControls/imageLayoutParams'
import { parseLayerPromptDoc } from './imageLayerControls/layerPromptDocument'
import { CollaborationError, type CanvasSnapshot, type JsonObject } from './protocol'
import { validateCanvasMaterialUrl } from './nativeMedia'

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const reject = (message: string): never => { throw new CollaborationError('INVALID_ARGUMENT', message) }

/** Read a saved native document without normalizing unsupported fields. */
export function imageLayerDocument(value: unknown): LayerPromptDoc | undefined {
  if (!object(value) || value.type !== 'doc') return undefined
  const doc: LayerPromptDoc = value
  const parsed = parseLayerPromptDoc(doc)
  if (!parsed || !isEqual(parsed.toJSON(), doc)) return undefined
  return doc
}

/** Check saved bindings while accepting older baseline documents with no explicit edge ID. */
export function matchesLayerInput(layer: Record<string, unknown>, sourceId: string, edgeId: string,
  inputUrl: string, connectionId?: string, fileChangeId?: string): boolean {
  return layer.version === 1 && (layer.inputSourceImage ?? layer.sourceImage) === inputUrl &&
    (!layer.inputNodeId || layer.inputNodeId === sourceId) &&
    (!layer.inputEdgeId || layer.inputEdgeId === edgeId) &&
    layer.inputConnectionId === connectionId &&
    (!layer.inputNodeId || layer.inputFileChangeId === fileChangeId)
}

/** Build the baseline shared task from the current confirmed connection and prepared document. */
export function buildImageLayerInput(snapshot: CanvasSnapshot, id: string): JsonObject {
  const node = snapshot.graph.nodes.find(item => item.id === id && item.type === 'imageLayoutTool')
  if (!node) return reject('图像分层节点不存在')
  const edges = snapshot.graph.edges.filter(edge => edge.target === id && edge.targetHandle === 'image_target')
  if (edges.length !== 1) return reject('请连接一张输入图片')
  const edge = edges[0]
  const source = snapshot.graph.nodes.find(item => item.id === edge.source && item.type === 'image')
  const image = source?.data.value
  if (typeof image !== 'string' || !image) return reject('请连接一张有效图片')
  validateCanvasMaterialUrl(image)
  const params = object(node.data.params) ? node.data.params : {}
  const layer = params.layerPrompt
  if (!object(layer) || layer.version !== 1 || !object(layer.sourcePreparation) || layer.sourcePreparation.status !== 'ready')
    return reject('请先准备图片和分层提示词')
  const edgeData = object(edge.data) ? edge.data : {}
  const sourceParams = object(source?.data.params) ? source.data.params : {}
  const fileChange = object(sourceParams.imageFileChange) ? sourceParams.imageFileChange : {}
  if (!matchesLayerInput(layer, source!.id, edge.id, image, typeof edgeData.imageLayerInputId === 'string' ? edgeData.imageLayerInputId : undefined,
    typeof fileChange.id === 'string' ? fileChange.id : undefined)) return reject('输入图片或连接已变化，请重新准备分层')
  if (typeof layer.sourceImage !== 'string' || layer.maxShortSide !== IMAGE_LAYERING_MAX_SHORT_SIDE)
    return reject('保存的分层图与当前输入不一致，请重新准备')
  validateCanvasMaterialUrl(layer.sourceImage)
  const { width, height } = layer.sourcePreparation
  if (typeof width !== 'number' || typeof height !== 'number') return reject('图片尺寸无效')
  const input = getImageLayeringInput({ sourceImage: layer.sourceImage, width, height, shortside: Math.min(width, height) })
  if (!input) return reject('图片尺寸超出分层支持范围')
  const doc = imageLayerDocument(layer.doc)
  if (!doc) return reject('分层提示词包含当前版本无法编辑的数据')
  const prompt = serializeImageLayeringPrompt(doc)
  if (prompt.length > IMAGE_LAYERING_MAX_PROMPT_LENGTH) return reject('分层提示词过长')
  return buildSharedImageLayerInput(id, input, prompt).data
}

/** An old plain-text prompt remains editable when preparing a previously unbound node. */
export function initialLayerDocument(params: Record<string, unknown>): LayerPromptDoc {
  return createLayerPromptDoc(typeof params.prompt === 'string' ? params.prompt : '')
}
