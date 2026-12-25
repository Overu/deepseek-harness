import { isBasicNodePermissionBlocked } from '@/components/canvasFlow/utils/modelPermission'
import type { ModelCatalog } from './nativeMedia'
import { allCanvasItems } from './graph'
import { CollaborationError, type CanvasSnapshot, type EditOperation } from './protocol'

export interface SharedSeedanceDraft { resultUrl: string; expiresAt: number; model: string; inputMode: string }
export type FormalAction = { type: 'createFormal'; sourceId: string; nodeId: string; edgeId: string; resolution: string }
const fail = (): never => { throw new CollaborationError('INVALID_ARGUMENT', '样片、模型或分辨率已变化，请重新选择') }

/** Read public draft metadata only when it describes the currently selected result. */
export function readSharedSeedanceDraft(value: unknown, url: unknown): SharedSeedanceDraft | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const draft = value as Partial<SharedSeedanceDraft>
  if (typeof draft.resultUrl !== 'string' || !draft.resultUrl || draft.resultUrl !== url ||
    !Number.isSafeInteger(draft.expiresAt) || draft.expiresAt! <= 0 || typeof draft.model !== 'string' || !draft.model ||
    typeof draft.inputMode !== 'string' || !draft.inputMode) return
  return { resultUrl: draft.resultUrl, expiresAt: draft.expiresAt!, model: draft.model, inputMode: draft.inputMode }
}

/** Return the current model's permitted formal resolutions. */
export function formalChoices(catalog: ModelCatalog, draft: SharedSeedanceDraft): Array<{ value: string; label: string }> {
  type Field = { field: string; formal_choices?: Array<{ value?: unknown; label?: unknown }> }
  type Mode = { value: string; params: Array<{ value: string; params: Field[] }> }
  const modes = catalog.modelsMap.video as Mode[] | undefined
  const mode = modes?.find(item => item.value === draft.inputMode)
  const model = mode?.params.find(item => item.value === draft.model)
  const field = model?.params?.find(item => item.field === 'resolution')
  return (field?.formal_choices ?? []).flatMap(choice =>
    typeof choice.value === 'string' && typeof choice.label === 'string' && !isBasicNodePermissionBlocked(catalog.modelNodePermission, 'video', { model: draft.model, resolution: choice.value })
      ? [{ value: choice.value, label: choice.label }] : [])
}

/** Plan a formal video and its input edge from the confirmed shared draft. */
export function planSeedanceFormal(snapshot: CanvasSnapshot, action: FormalAction, catalog: ModelCatalog): EditOperation[] {
  const { nodes, edges } = allCanvasItems(snapshot.graph)
  const source = snapshot.graph.nodes.find(node => node.id === action.sourceId && node.type === 'video')
  const draft = readSharedSeedanceDraft(source?.data.seedanceDraft, source?.data.value)
  const choice = draft && formalChoices(catalog, draft).find(item => item.value === action.resolution)
  const task = source?.data.taskInfo
  if (!source || !draft || !choice || draft.expiresAt <= Date.now() || source.editable === false ||
      (task && typeof task === 'object' && !Array.isArray(task) && task.status === 'running') ||
      !snapshot.nodeRevisions[source.id] || !snapshot.permissions.canExecute || nodes.some(node => node.id === action.nodeId) ||
      edges.some(edge => edge.id === action.edgeId) || !/^[A-Za-z0-9_-]{1,64}$/.test(action.nodeId) ||
      !/^[A-Za-z0-9_-]{1,512}$/.test(action.edgeId)) return fail()
  const existing = nodes.find((node) => {
    if (node.type !== 'video' || node.data.value || !edges.some(edge => edge.source === source.id && edge.target === node.id)) return false
    const params = node.data.params
    if (!params || typeof params !== 'object' || Array.isArray(params) || params.resolution !== action.resolution) return false
    const reference = params.seedanceDraftSource
    return !!reference && typeof reference === 'object' && !Array.isArray(reference) &&
      reference.nodeId === source.id && reference.resultUrl === draft.resultUrl
  })
  if (existing) throw new CollaborationError('TOOL_PENDING', '已有相同分辨率的正片节点，请选择该节点核对或继续生成')
  const width = typeof source.width === 'number' && source.width > 0 ? source.width : 400
  const height = typeof source.height === 'number' && source.height > 0 ? source.height : 400
  const x = source.position.x + width + 100
  let y = source.position.y
  const column = nodes.filter(node => node.parentId === source.parentId && node.position.x < x + width &&
    node.position.x + (typeof node.width === 'number' ? node.width : 400) > x).sort((a, b) => a.position.y - b.position.y)
  for (const node of column) {
    if (y + height + 100 <= node.position.y) break
    y = Math.max(y, node.position.y + (typeof node.height === 'number' ? node.height : 400) + 100)
  }
  const extra = { width, height, ...(typeof source.parentId === 'string' && source.parentId ? { parentId: source.parentId } : {}) }
  return [
    { type: 'createNode', nodeId: action.nodeId, nodeType: 'video', position: { x, y }, extra, data: {
      title: `正片 ${choice.label}: ${typeof source.data.title === 'string' ? source.data.title : ''}`,
      value: '', params: { modelType: draft.inputMode, model: draft.model, resolution: choice.value,
        seedanceDraftSource: { nodeId: source.id, resultUrl: draft.resultUrl } },
    } },
    { type: 'createEdge', edgeId: action.edgeId, sourceNodeId: source.id, targetNodeId: action.nodeId,
      sourceHandle: 'video_source', targetHandle: 'video_target', extra: { type: 'default' } },
  ]
}
