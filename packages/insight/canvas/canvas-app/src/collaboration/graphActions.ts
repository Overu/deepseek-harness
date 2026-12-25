import { editableTool, createBasicNode, configureMedia, createToolNode, configureTool, type ConfigureAction, type CreateAction, type CreateToolAction, type ConfigureToolAction, type ModelCatalog } from './nativeMedia'
import type { Node } from '@xyflow/react'
import type { Edge } from '@xyflow/react'
import { planTemplateImport } from './templateImport'
import { planAgentCreate, type AgentCreateAction } from '../agent-collaboration-create'
import settings from '@/components/canvasFlow/settings/setting'
import util from '@/components/canvasFlow/utils/util'
import { assignNodeTitles } from '@/components/canvasFlow/utils/nodeNaming'
import { allCanvasItems } from './graph'
import { planGridCrop, type GridCropAction } from './gridCrop'
import { planResultSelection, type SelectResultAction } from './nativeResults'
import { absoluteNodePosition, planGroupAction, type GroupAction } from './groupActions'
import { planNativeParameters, type NativeParameterEdit } from './nativeParameters'
import { CollaborationError, MAX_CANVAS_COMMAND_OPERATIONS, type CanvasEdge, type CanvasNode, type CanvasSnapshot, type EditOperation, type Json, type JsonObject } from './protocol'
import { planSeedanceFormal, type FormalAction } from './seedanceFormal'

/** Canvas gestures that the collaboration service can submit as one command. */
export type GraphAction =
  | AgentCreateAction
  | CreateAction
  | ConfigureAction
  | CreateToolAction
  | ConfigureToolAction
  | GroupAction
  | SelectResultAction
  | GridCropAction
  | FormalAction
  | { type: 'parameters'; id: string; edits: NativeParameterEdit[] }
  | { type: 'createInputs'; id: string }
  | { type: 'createBatch'; items: CreateAction[] }
  | { type: 'importTemplate'; nodes: Node[]; edges: Edge[] }
  | { type: 'reorderInputs'; id: string; edgeIds: string[] }
  | { type: 'move'; positions: { id: string; x: number; y: number }[] }
  | { type: 'resize'; id: string; x: number; y: number; width: number; height: number }
  | { type: 'duplicate'; ids: string[]; offset: { x: number; y: number } }
  | { type: 'delete'; ids: string[]; edgeIds: string[] }
  | { type: 'connect'; source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }

const fail = (message: string): never => { throw new CollaborationError('INVALID_ARGUMENT', message) }
const finite = (value: number) => Number.isFinite(value)
const revision = (values: Record<string, string>, id: string) => values[id] ?? fail('画布对象版本缺失，请重新读取')
const copy = (value: Json): Json => JSON.parse(JSON.stringify(value)) as Json
const fieldSet = (source: JsonObject, fields: readonly string[]) => {
  const result: JsonObject = {}
  for (const field of fields) if (source[field] !== undefined && source[field] !== null) result[field] = copy(source[field])
  return result
}
const dataFields = ['title', 'params', 'value', 'titleStyle', 'dimensionMeta', 'type'] as const
const extraFields = ['style', 'measured', 'width', 'height', 'extent', 'parentId', 'zIndex'] as const
const edgeFields = ['type', 'label', 'style', 'data', 'className', 'animated', 'zIndex', 'markerStart', 'markerEnd'] as const
const transientNodeFields = new Set(['id', 'type', 'position', 'data', 'selected', 'dragging', 'hover', 'editable', 'deletable', 'draggable', 'showRunButton', ...extraFields])
const transientDataFields = new Set(['title', 'params', 'value', 'titleStyle', 'dimensionMeta', 'type', 'taskInfo', 'product', 'ocrInfo', 'tempFile', 'virtual', 'time', 'modelParamsReadOnly', 'ungroupable', 'interruptible', 'table'])
const transientEdgeFields = new Set(['id', 'source', 'target', 'sourceHandle', 'targetHandle', 'selected', ...edgeFields])

/** Apply the native node resizer's type, minimum-size and aspect-ratio rules.
 * @param node - The confirmed node being resized.
 * @param width - The proposed width.
 * @param height - The proposed height.
 */
export function validateNativeResize(
  node: { type?: string; width?: unknown; height?: unknown; measured?: unknown; data: Record<string, unknown> },
  width: number,
  height: number,
): void {
  if (!finite(width) || !finite(height) || width <= 0 || height <= 0) fail('节点尺寸无效')
  if (!node.type || !['text', 'image', 'video'].includes(node.type)) fail('此节点类型不支持调整尺寸')
  const metadata = node.data.dimensionMeta
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata) && 'status' in metadata && metadata.status === 'pending') fail('节点尺寸仍在加载，请稍后重试')
  const hasMedia = Boolean(node.data.value)
  const minWidth = node.type === 'text' || !hasMedia ? 400 : 160
  const minHeight = node.type === 'text' ? 400 : 160
  if (width < minWidth || height < minHeight) fail('节点尺寸小于允许的最小值')
  if (node.type !== 'text') {
    const measured = node.measured && typeof node.measured === 'object' && !Array.isArray(node.measured) ? node.measured : {}
    const measuredWidth = 'width' in measured ? measured.width : undefined
    const measuredHeight = 'height' in measured ? measured.height : undefined
    const useMeasured = typeof measuredWidth === 'number' && measuredWidth > 0 && typeof measuredHeight === 'number' && measuredHeight > 0
    const oldWidth = useMeasured ? measuredWidth : node.width
    const oldHeight = useMeasured ? measuredHeight : node.height
    if (typeof oldWidth === 'number' && typeof oldHeight === 'number' && oldWidth > 0 && oldHeight > 0 &&
        Math.abs(width / height - oldWidth / oldHeight) > 0.01) fail('图片和视频节点需保持原有宽高比例')
  }
}

/** Plans named operations against one confirmed snapshot without changing its graph.
 * @param snapshot - The confirmed graph and its revisions.
 * @param action - The native canvas gesture to translate into protocol operations.
 * @param catalog - Resident model definitions and permissions for basic nodes.
 * @returns The operations to submit atomically after checking the snapshot is still current.
 */
export function planGraphAction(snapshot: CanvasSnapshot, action: GraphAction, catalog?: ModelCatalog): EditOperation[] {
  const { nodes, edges } = allCanvasItems(snapshot.graph)
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const virtualNodes = new Set(snapshot.graph.virtualNodes?.map(node => node.id))
  const virtualEdges = new Set(snapshot.graph.virtualEdges?.map(edge => edge.id))
  const getNode = (id: string) => nodeById.get(id) ?? fail('节点不存在，请重新读取画布')
  const nodeRevision = (id: string) => revision(snapshot.nodeRevisions, id)
  const edgeRevision = (id: string) => revision(snapshot.edgeRevisions, id)
  const running = (node: CanvasNode) => {
    const task = node.data.taskInfo
    return !!task && typeof task === 'object' && !Array.isArray(task) && task.status === 'running'
  }
  const protectedIds = new Set(nodes.filter(node => node.deletable === false).map(node => node.id))
  for (const edge of edges) if (edge.deletable === false) { protectedIds.add(edge.source); protectedIds.add(edge.target) }
  for (const id of protectedIds) {
    const parent = nodeById.get(id)?.parentId
    if (typeof parent === 'string' && parent) protectedIds.add(parent)
  }
  const closure = (ids: readonly string[]) => {
    const chosen = new Set(ids)
    for (const id of chosen) getNode(id)
    let changed = true
    while (changed) {
      changed = false
      for (const node of nodes) if (typeof node.parentId === 'string' && chosen.has(node.parentId) && !chosen.has(node.id)) {
        chosen.add(node.id); changed = true
      }
    }
    return chosen
  }
  const edgeOperation = (edge: CanvasEdge, source: string, target: string): EditOperation => {
    if (Object.keys(edge).some(key => !transientEdgeFields.has(key))) return fail('连线包含无法安全复制的扩展字段')
    const extra = fieldSet(edge, edgeFields)
    if (extra.data && typeof extra.data === 'object' && !Array.isArray(extra.data)) {
      delete extra.data.virtual
    }
    return { type: 'createEdge', edgeId: crypto.randomUUID(), sourceNodeId: source, targetNodeId: target,
      sourceHandle: typeof edge.sourceHandle === 'string' ? edge.sourceHandle : null,
      targetHandle: typeof edge.targetHandle === 'string' ? edge.targetHandle : null,
      ...(virtualEdges.has(edge.id) || virtualNodes.has(edge.source) || virtualNodes.has(edge.target) ? { virtual: true } : {}), extra }
  }
  switch (action.type) {
    case 'importTemplate':
      return planTemplateImport(snapshot, action.nodes, action.edges)
    case 'createFormal':
      return planSeedanceFormal(snapshot, action, catalog ?? fail('节点配置尚未就绪'))
    case 'agentCreate':
      return [planAgentCreate(snapshot, action, catalog ?? fail('节点配置尚未就绪'))]
    case 'group':
    case 'ungroup':
    case 'renameGroup':
    case 'layout':
      return planGroupAction(snapshot, action)
    case 'createTool': {
      const operation = createToolNode(snapshot, action, catalog ?? fail('节点配置尚未就绪'))
      if (operation.type !== 'createNode') return fail('创建节点失败')
      if (!action.sourceId) return [operation]
      const source = getNode(action.sourceId)
      if (!['text', 'image', 'video', 'audio'].includes(source.type) || source.editable === false || running(source) || source.data.type === 'tool' || virtualNodes.has(source.id))
        return fail('当前节点无法创建后续工具')
      nodeRevision(source.id)
      if (source.type === 'video' && action.nodeType === 'storyboardTool') {
        const params = operation.data.params
        operation.data.params = { ...(params && typeof params === 'object' && !Array.isArray(params) ? params : {}), mode: 'video_understand' }
      }
      const staged: CanvasSnapshot = { ...snapshot, graph: { ...snapshot.graph, nodes: [...snapshot.graph.nodes,
        { id: operation.nodeId, type: operation.nodeType, position: operation.position, data: operation.data }] } }
      return [operation, ...planGraphAction(staged, { type: 'connect', source: source.id, target: operation.nodeId })]
    }
    case 'configureTool':
      nodeRevision(action.id)
      return configureTool(snapshot, action)
    case 'create':
      return [createBasicNode(snapshot, action, catalog ?? fail('节点配置尚未就绪'))]
    case 'createInputs': {
      const target = editableTool(snapshot, action.id)
      if (!snapshot.graph.nodes.some(node => node.id === target.id)) return fail('无法给虚拟工具节点创建输入')
      const expected = settings.toolQuickConnectMap[target.type] ??
        (['videoProcessTool', 'videoEditorTool'].includes(target.type) ? ['video'] as const :
          ['imageEditorTool', 'poseTool'].includes(target.type) ? ['image'] as const : [])
      const missing = expected.filter(kind => !edges.some(edge => edge.target === target.id &&
        (typeof edge.targetHandle === 'string' && edge.targetHandle.split('_')[0] === kind || (!edge.targetHandle && nodes.some(node => node.id === edge.source && node.type === kind)))))
      if (!missing.length) return fail('所需输入已连接')
      const origin = absoluteNodePosition(target, getNode)
      const staged: CanvasSnapshot = { ...snapshot, graph: { ...snapshot.graph, nodes: [...snapshot.graph.nodes] } }
      const result: EditOperation[] = []
      for (const [index, kind] of missing.entries()) {
        const position = { x: origin.x - 540,
          y: origin.y + (index - (missing.length - 1) / 2) * 480 }
        const input = createBasicNode(staged, { type: 'create', nodeType: kind, position }, catalog ?? fail('节点配置尚未就绪'))
        if (input.type !== 'createNode') return fail('创建输入节点失败')
        staged.graph.nodes.push({ id: input.nodeId, type: input.nodeType, position, data: input.data })
        result.push(input, ...planGraphAction(staged, { type: 'connect', source: input.nodeId, target: target.id }))
      }
      return result
    }
    case 'createBatch': {
      if (!action.items.length || action.items.length > MAX_CANVAS_COMMAND_OPERATIONS) return fail('创建节点数量无效')
      const modelCatalog = catalog ?? fail('节点配置尚未就绪')
      const staged: CanvasSnapshot = { ...snapshot, graph: { ...snapshot.graph, nodes: [...snapshot.graph.nodes] } }
      return action.items.map((item) => {
        if (item.type !== 'create') return fail('创建节点类型无效')
        const operation = createBasicNode(staged, item, modelCatalog)
        if (operation.type !== 'createNode') return fail('创建节点失败')
        staged.graph.nodes.push({ id: operation.nodeId, type: operation.nodeType, position: operation.position, data: operation.data })
        return operation
      })
    }
    case 'selectResult':
      return planResultSelection(snapshot, action)
    case 'gridCrop':
      return planGridCrop(snapshot, action, catalog ?? fail('节点配置尚未就绪'))
    case 'parameters':
      return planNativeParameters(snapshot, action.id, action.edits, catalog ?? fail('节点配置尚未就绪'))
    case 'configure':
      nodeRevision(action.id)
      return configureMedia(snapshot, action, catalog ?? fail('节点配置尚未就绪'))
    case 'reorderInputs': {
      const node = getNode(action.id)
      if (node.editable === false || running(node) || node.data.type === 'tool' || virtualNodes.has(node.id))
        return fail('当前节点不支持调整输入顺序')
      const incoming = edges.filter(edge => edge.target === node.id)
      const sorted = new Set(action.edgeIds)
      const moving = incoming.filter(edge => sorted.has(edge.id))
      if (moving.length !== action.edgeIds.length || moving.some(edge => edge.deletable === false || virtualEdges.has(edge.id)))
        return fail('输入连线已变化或受到保护，请重新选择节点')
      let index = 0
      const edgeIds = incoming.map(edge => sorted.has(edge.id) ? action.edgeIds[index++] : edge.id)
      if (edgeIds.every((id, i) => incoming[i].id === id)) return []
      return [{ type: 'reorderEdges', targetNodeId: node.id, edgeIds,
        expectedEdgeRevisions: Object.fromEntries(edgeIds.map(id => [id, edgeRevision(id)])) }]
    }
    case 'move': {
      const seen = new Set<string>()
      return action.positions.flatMap(({ id, x, y }) => {
        if (seen.has(id) || !finite(x) || !finite(y)) return fail('节点位置无效')
        seen.add(id)
        const node = getNode(id)
        if (node.draggable === false || node.editable === false) return fail('该节点不能移动')
        if (node.position.x === x && node.position.y === y) return []
        return [{ type: 'patchNode' as const, nodeId: id, nodeRevision: nodeRevision(id), patch: { position: { x, y } }, removePaths: [] }]
      })
    }
    case 'resize': {
      const { id, x, y, width, height } = action
      if (![x, y, width, height].every(finite) || width <= 0 || height <= 0) return fail('节点尺寸无效')
      const node = getNode(id)
      if (node.editable === false) return fail('该节点不能调整尺寸')
      validateNativeResize(node, width, height)
      const patch: JsonObject = {}
      if (node.position.x !== x || node.position.y !== y) patch.position = { x, y }
      if (node.width !== width) patch.width = width
      if (node.height !== height) patch.height = height
      if (patch.width !== undefined || patch.height !== undefined) {
        patch.measured = { width, height }
        const metadata = node.data.dimensionMeta
        const source = metadata && typeof metadata === 'object' && !Array.isArray(metadata) && typeof metadata.sourceValue === 'string'
          ? metadata.sourceValue : node.data.value
        if (node.type !== 'text' && typeof source === 'string' && source) patch.data = { dimensionMeta: { sourceValue: source, status: 'valid', mode: 'manual' } }
      }
      if (!Object.keys(patch).length) return []
      return [{ type: 'patchNode', nodeId: id, nodeRevision: nodeRevision(id), patch, removePaths: [] }]
    }
    case 'duplicate': {
      if (!finite(action.offset.x) || !finite(action.offset.y)) return fail('复制偏移量无效')
      const chosen = closure(action.ids)
      for (const id of chosen) {
        const node = getNode(id)
        if (protectedIds.has(id)) return fail('受保护节点不能复制')
        if (running(node)) return fail('正在运行的节点不能复制')
        if (['imageEditorTool', 'videoEditorTool', 'directorDeskTool', 'videoProcessTool'].includes(node.type))
          return fail('包含独立编辑工程的节点暂不支持复制')
      }
      const ids = new Map([...chosen].map(id => [id, crypto.randomUUID()]))
      const pending = nodes.filter(node => chosen.has(node.id))
      const ordered: CanvasNode[] = []
      while (pending.length) {
        const index = pending.findIndex(node => typeof node.parentId !== 'string' || !ids.has(node.parentId) || ordered.some(parent => parent.id === node.parentId))
        if (index < 0) return fail('节点分组关系无效')
        ordered.push(...pending.splice(index, 1))
      }
      const named = assignNodeTitles({
        existingNodes: nodes.map(node => ({ id: node.id, type: node.type, position: node.position, data: node.data })),
        nodesToAdd: ordered.map(node => ({ id: ids.get(node.id)!, type: node.type, position: node.position, data: node.data })),
        mode: 'copy',
      })
      const operations: EditOperation[] = ordered.map((node) => {
        if (!Object.hasOwn(settings.nodeTitleMap, node.type)) return fail('无法复制此类型的协作节点')
        if (node.psdCoverAssetRef !== undefined) return fail('此节点的封面资产暂不支持复制')
        if (node.data.tempFile) return fail('上传中的节点暂不支持复制')
        if ((node.type !== 'group' && (node.data.ungroupable !== undefined || node.data.interruptible !== undefined)) ||
            (node.type !== 'storyboardTool' && node.data.table !== undefined)) return fail('节点包含无法安全复制的扩展字段')
        if (
          Object.keys(node).some(key => !transientNodeFields.has(key)) ||
          Object.keys(node.data).some(key => !transientDataFields.has(key))
        )
          return fail('节点包含无法安全复制的扩展字段')
        const data = fieldSet(node.data, node.type === 'storyboardTool' ? [...dataFields, 'table'] : dataFields)
        if (node.data.modelParamsReadOnly === true) {
          if (!['text', 'image', 'video'].includes(node.type)) return fail('此节点的参数保护暂不支持复制')
          data.modelParamsReadOnly = true
        }
        if (node.type === 'group') for (const field of ['ungroupable', 'interruptible']) {
          if (node.data[field] === false) data[field] = false
        }
        const title = named.find(item => item.id === ids.get(node.id))?.data.title
        if (typeof title === 'string') data.title = title
        if (data.type !== undefined && !(['image', 'video', 'audio', 'panoramaTool'].includes(node.type) || (node.type === 'text' && data.type === 'upload'))) return fail('此节点的来源类型暂不支持复制')
        const extra = fieldSet(node, extraFields)
        if (node.editable === false) extra.editable = false
        if (node.draggable === false) extra.draggable = false
        if (node.type === 'group' && typeof node.showRunButton === 'boolean') extra.showRunButton = node.showRunButton
        const parent = typeof node.parentId === 'string' ? node.parentId : undefined
        const position = { ...node.position }
        if (parent && ids.has(parent)) extra.parentId = ids.get(parent)!
        else {
          delete extra.parentId; delete extra.extent
          const visited = new Set<string>()
          let ancestor = parent
          while (ancestor) {
            if (visited.has(ancestor)) return fail('节点分组关系无效')
            visited.add(ancestor)
            const current = getNode(ancestor)
            position.x += current.position.x; position.y += current.position.y
            ancestor = typeof current.parentId === 'string' ? current.parentId : undefined
          }
          position.x += action.offset.x; position.y += action.offset.y
        }
        if (!finite(position.x) || !finite(position.y)) return fail('节点位置无效')
        return { type: 'createNode', nodeId: ids.get(node.id)!, nodeType: node.type, position, data, extra,
          ...(virtualNodes.has(node.id) ? { virtual: true } : {}), copyFrom: { nodeId: node.id, nodeRevision: nodeRevision(node.id) } }
      })
      for (const edge of edges)
        if (chosen.has(edge.target))
          operations.push(edgeOperation(edge, ids.get(edge.source) ?? edge.source, ids.get(edge.target)!))
      return operations
    }
    case 'delete': {
      const deleting = closure(action.ids)
      for (const id of deleting) {
        const node = getNode(id)
        if (protectedIds.has(id)) return fail('受保护节点不能删除')
        if (running(node)) return fail('正在运行的节点不能删除')
      }
      const removedEdges = new Set<string>()
      const operations: EditOperation[] = []
      for (const id of new Set(action.edgeIds)) {
        const edge = edges.find(candidate => candidate.id === id) ?? fail('连线不存在，请重新读取画布')
        if (edge.deletable === false) return fail('受保护连线不能删除')
        if (deleting.has(edge.source) || deleting.has(edge.target)) continue
        operations.push({ type: 'deleteEdge', edgeId: id, edgeRevision: edgeRevision(id) })
        removedEdges.add(id)
      }
      for (const node of nodes) if (deleting.has(node.id)) {
        const incident = edges.filter(edge => !removedEdges.has(edge.id) && (edge.source === node.id || edge.target === node.id))
        const expectedEdgeRevisions = Object.fromEntries(incident.map(edge => [edge.id, edgeRevision(edge.id)]))
        operations.push({ type: 'deleteNode', nodeId: node.id, nodeRevision: nodeRevision(node.id), expectedEdgeRevisions })
        incident.forEach(edge => removedEdges.add(edge.id))
      }
      return operations
    }
    case 'connect': {
      const source = getNode(action.source)
      const target = getNode(action.target)
      const flowNodes: Node[] = nodes.map(node => ({ id: node.id, type: node.type, position: node.position, data: node.data }))
      const handlerMap: Record<string, readonly { id: string; type: string }[]> = settings.handlersMap
      const sourceHandles = (handlerMap[source.type] ?? []).filter(handle => handle.type === 'source').map(handle => handle.id)
      const targetHandles = (handlerMap[target.type] ?? []).filter(handle => handle.type === 'target').map(handle => handle.id)
      let sourceHandle = action.sourceHandle ?? null
      let targetHandle = action.targetHandle ?? null
      if (sourceHandle === null && targetHandle === null) {
        const pair = sourceHandles.flatMap(sourceId => targetHandles.map(targetId => ({ sourceId, targetId })))
          .find(({ sourceId, targetId }) => sourceId.split('_')[0] === targetId.split('_')[0] &&
            util.validateConnection({ source: source.id, target: target.id, sourceHandle: sourceId, targetHandle: targetId }, flowNodes))
        if (!pair) return fail('此节点没有兼容的连接端口')
        sourceHandle = pair.sourceId; targetHandle = pair.targetId
      }
      const connection = { source: source.id, target: target.id, sourceHandle, targetHandle }
      if (!util.validateConnection(connection, flowNodes)) return fail('此节点连接不受支持')
      const edge: CanvasEdge = { id: crypto.randomUUID(), ...connection }
      if (!util.isAllowHandler(edge)) {
        const flowTarget = flowNodes.find(node => node.id === target.id)!
        const calibrated = { ...connection, id: edge.id }
        if (!util.calibrateEdge(flowTarget, calibrated)) return fail('此节点连接不受支持')
        edge.targetHandle = calibrated.targetHandle ?? null
      }
      if (edges.some(existing => existing.source === edge.source && existing.target === edge.target && (existing.sourceHandle ?? null) === edge.sourceHandle && (existing.targetHandle ?? null) === edge.targetHandle)) return fail('此端口已经连接')
      return [{ type: 'createEdge', edgeId: edge.id, sourceNodeId: edge.source, targetNodeId: edge.target,
        sourceHandle: typeof edge.sourceHandle === 'string' ? edge.sourceHandle : null,
        targetHandle: typeof edge.targetHandle === 'string' ? edge.targetHandle : null,
        ...(virtualNodes.has(source.id) || virtualNodes.has(target.id) ? { virtual: true } : {}), extra: {} }]
    }
  }
}
