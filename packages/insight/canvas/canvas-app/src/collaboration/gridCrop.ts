import { buildGridCropNodes } from '@/components/canvasFlow/customNode/image/gridCropNodes'
import { cropAndUploadGridImage, getGridCropRects, type UploadedGridCrop } from '@/components/canvasFlow/customNode/image/gridCropImage'
import { getCanvasViewBinding } from '../canvas-service-binding'
import { allCanvasItems } from './graph'
import { editableMedia, validateCanvasMaterialUrl, type ModelCatalog } from './nativeMedia'
import { CollaborationError, type CanvasNode, type CanvasSnapshot, type EditOperation, type Json, type JsonObject } from './protocol'
import { canvasUploadCopy, uploadCanvasMaterial, validateCanvasMedia } from './uploads'
import type { CollaborationView } from './view'

export type GridCropAction = { type: 'gridCrop'; id: string; sourceUrl: string; groupId: string; crops: (UploadedGridCrop & { nodeId: string })[] }

const invalid = (message: string): never => { throw new CollaborationError('INVALID_ARGUMENT', message) }
const json = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json
const fields = (source: Record<string, unknown>, names: string[]): JsonObject => {
  const result: JsonObject = {}
  for (const name of names) if (source[name] != null) result[name] = json(source[name])
  return result
}

/** Translate the baseline crop group layout into a single collaboration command. */
export function planGridCrop(snapshot: CanvasSnapshot, action: GridCropAction, catalog: ModelCatalog): EditOperation[] {
  const source = editableMedia(snapshot, action.id)
  if (source.type !== 'image' || source.data.value !== action.sourceUrl || !snapshot.nodeRevisions[source.id])
    return invalid('原图片已发生变化，请重新裁切')
  validateCanvasMaterialUrl(action.sourceUrl)
  const { nodes } = allCanvasItems(snapshot.graph)
  const byId = new Map(nodes.map(node => [node.id, node]))
  const ids = [action.groupId, ...action.crops.map(crop => crop.nodeId)]
  if (new Set(ids).size !== ids.length || ids.some(id => !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || byId.has(id)))
    return invalid('裁切节点编号无效或已存在')
  if (!action.crops.length || action.crops.length > 25) return invalid('宫格裁切数量无效')
  const rows = Math.max(...action.crops.map(crop => crop.row))
  const columns = Math.max(...action.crops.map(crop => crop.column))
  if (rows * columns !== action.crops.length || rows * columns < 2) return invalid('宫格裁切数量无效')
  const totalWidth = action.crops.filter(crop => crop.row === 1).reduce((total, crop) => total + crop.width, 0)
  const totalHeight = action.crops.filter(crop => crop.column === 1).reduce((total, crop) => total + crop.height, 0)
  const rects = getGridCropRects(totalWidth, totalHeight, columns, rows)
  action.crops.forEach((crop, index) => {
    const rect = rects[index]
    if (!rect || (Object.keys(rect) as (keyof typeof rect)[]).some(key => rect[key] !== crop[key])) invalid('宫格裁切尺寸无效')
    validateCanvasMaterialUrl(crop.url)
  })
  const position = { ...source.position }
  const seen = new Set([source.id])
  let parent = source.parentId
  while (typeof parent === 'string' && parent) {
    if (seen.has(parent)) return invalid('节点分组关系无效')
    seen.add(parent)
    const current: CanvasNode | undefined = byId.get(parent)
    if (!current || current.type !== 'group') return invalid('节点分组关系无效')
    position.x += current.position.x
    position.y += current.position.y
    parent = current.parentId
  }
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return invalid('节点位置无效')
  const width = typeof source.width === 'number' && source.width > 0 ? source.width : 400
  const created = buildGridCropNodes({
    crops: action.crops,
    existingNodes: nodes.map(node => ({ id: node.id, type: node.type, position: node.position, data: node.data })),
    sourcePosition: position,
    sourceWidth: width, modelsMap: catalog.modelsMap, modelNodePermission: catalog.modelNodePermission,
    groupId: action.groupId, nodeIds: action.crops.map(crop => crop.nodeId) })
  return [{ type: 'patchNode', nodeId: source.id, nodeRevision: snapshot.nodeRevisions[source.id], patch: {}, removePaths: [] },
    ...created.map(node => ({ type: 'createNode' as const, nodeId: node.id, nodeType: node.type!, position: node.position,
      data: fields(node.data, ['title', 'params', 'value', 'titleStyle', 'dimensionMeta', 'type']),
      extra: fields({ style: node.style, measured: node.measured, width: node.width, height: node.height,
        extent: node.extent, parentId: node.parentId, zIndex: node.zIndex }, ['style', 'measured', 'width', 'height', 'extent', 'parentId', 'zIndex']) }))]
}

/** Upload crop assets against the selected lease and publish the baseline group atomically. */
export async function runGridCrop(
  view: CollaborationView,
  id: string,
  url: string,
  columns: number,
  rows: number,
  signal: AbortSignal,
): Promise<string[]> {
  const binding = getCanvasViewBinding()
  const graph = view.graph
  if (!binding || binding.collaboration !== view || !graph || !view.getState().canEdit)
    throw new CollaborationError('READ_ONLY', canvasUploadCopy.paused)
  validateCanvasMaterialUrl(url)
  await graph.flushParameters?.(id)
  const edit = graph.edit(id)
  const actor = view.getState().actorUserId
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  const unregister = binding.onRelease(abort)
  let uploading = false
  const active = () => !signal.aborted && !controller.signal.aborted && getCanvasViewBinding() === binding &&
    binding.collaboration === view && edit.isCurrent() && view.getState().actorUserId === actor &&
    binding.store.getState().nodes.find(node => node.id === id)?.data.value === url
  const verify = () => {
    if (!active()) throw new CollaborationError('UPLOAD_PAUSED', canvasUploadCopy.paused)
  }
  try {
    verify()
    edit.recordActivity()
    const nodeIds = new Map<number, string>()
    const crops = await cropAndUploadGridImage({ url, sourceNodeId: id, columns, rows, signal: controller.signal, assertActive: verify,
      upload: async (file, rect) => {
        try {
          verify()
          edit.recordActivity()
          await validateCanvasMedia('image', file)
          verify()
          const nodeId = crypto.randomUUID()
          nodeIds.set(rect.index, nodeId)
          uploading = true
          return await uploadCanvasMaterial(binding.canvasId, actor, nodeId, 'image', file, active, controller.signal)
        } catch (error) { controller.abort(); throw error }
      },
    })
    verify()
    return await edit.save({ type: 'gridCrop', id, sourceUrl: url, groupId: crypto.randomUUID(),
      crops: crops.map(crop => ({ ...crop, nodeId: nodeIds.get(crop.index)! })) })
  } catch (error) {
    controller.abort()
    if (uploading) throw new CollaborationError('UPLOAD_PAUSED', '部分裁切素材可能已上传，请先核对素材库再重试')
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
    unregister()
  }
}
