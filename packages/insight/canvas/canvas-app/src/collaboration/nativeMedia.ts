import { getCompleteMediaNodeDimensions, getMediaDimensionPolicy, resolveMediaNodeDimensions } from '@/components/canvasFlow/utils/mediaDimensions'
import { loadIntrinsicMediaDimensions } from '@/components/canvasFlow/utils/mediaDimensionLoader'
import type { Node } from '@xyflow/react'
import { MAX_CONTENT_LENGTH, MAX_TITLE_LENGTH, STANDARD_NODE_TYPES, type NodeChanges, type NodeConfiguration, type StandardNodeType } from '../../../src/shared/canvas-agent-protocol'
import { assignNodeTitles, validateNodeTitle } from '@/components/canvasFlow/utils/nodeNaming'
import util, { applyEmptyMediaNodeDimensions } from '@/components/canvasFlow/utils/util'
import { resolveAgentNodeConfiguration } from '../agent-model-policy'
import { resolveAgentNodePatch, type AgentNodeState } from '../agent-node-policy'
import { allCanvasItems, findCanvasNode } from './graph'
import { readStoryboardTable } from './toolTable'
import { CollaborationError, type CanvasNode, type CanvasSnapshot, type EditOperation, type Json, type JsonObject } from './protocol'

export type ModelCatalog = Pick<AgentNodeState, 'modelsMap' | 'modelNodePermission'>
export type CreateAction = {
  type: 'create'
  nodeType: StandardNodeType
  position: { x: number; y: number }
  nodeId?: string
  content?: { type: 'text'; value: string } | { type: 'media'; url: string } }
export type ConfigureAction = { type: 'configure'; id: string; changes?: NodeChanges; configuration?: NodeConfiguration }
export type CreateToolAction = { type: 'createTool'; nodeType: string; position: { x: number; y: number }; nodeId?: string; sourceId?: string }
export type ConfigureToolAction = { type: 'configureTool'; id: string; title?: string; table?: JsonObject }

const canvasToolTypes = new Set(['poseTool', 'highDefinitionTool', 'highDefinitionVideoTool', 'videoProcessTool',
  'imageLayoutTool', 'textRedrawTool', 'imageEditorTool', 'multiViewTool', 'imageLipSyncTool', 'poseTransVideoTool',
  'audioClipTool', 'videoClipTool', 'videoEditorTool', 'directorDeskTool', 'sizeAdaptTool', 'imageInpaintTool', 'storyboardTool', 'panoramaTool'])

/** Whether a node is an ordinary baseline tool and can be created on a shared canvas. */
export function isCanvasToolType(type?: string): boolean { return !!type && canvasToolTypes.has(type) }

const cleanJson = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json

/** Create a baseline tool with its default editable fields. Runtime state is populated by the server. */
export function createToolNode(snapshot: CanvasSnapshot, action: CreateToolAction, catalog: ModelCatalog): EditOperation {
  if (!isCanvasToolType(action.nodeType) || !Number.isFinite(action.position.x) || !Number.isFinite(action.position.y))
    throw new CollaborationError('INVALID_ARGUMENT', '工具类型或坐标无效')
  const existing = allCanvasItems(snapshot.graph).nodes
  if (action.nodeId !== undefined && (!/^[a-zA-Z0-9_-]{1,64}$/.test(action.nodeId) || existing.some(node => node.id === action.nodeId)))
    throw new CollaborationError('INVALID_ARGUMENT', '节点编号无效或已存在')
  const node: Node = util.createNode(catalog.modelsMap, { type: action.nodeType, position: action.position }, catalog.modelNodePermission)
  if (action.nodeId) node.id = action.nodeId
  const [named]: Node[] = assignNodeTitles({ existingNodes: existing, nodesToAdd: [node], mode: 'auto' })
  const data: JsonObject = {}
  for (const field of ['title', 'params', 'value', 'titleStyle', 'table']) {
    if (named.data[field] != null) data[field] = cleanJson(named.data[field])
  }
  return { type: 'createNode', nodeId: named.id, nodeType: action.nodeType, position: action.position, data, extra: {} }
}

/** Resolve a tool from the confirmed graph before acquiring its editing lease. */
export function editableTool(snapshot: CanvasSnapshot, id: string): CanvasNode {
  const node = findCanvasNode(snapshot.graph, id)
  if (!node || !isCanvasToolType(node.type) || node.editable === false || node.data.type === 'tool')
    throw new CollaborationError('READ_ONLY', '当前工具节点不可编辑')
  const task = node.data.taskInfo
  if (task && typeof task === 'object' && !Array.isArray(task) && task.status === 'running')
    throw new CollaborationError('NODE_RUNNING', '节点正在运行')
  return node
}

/** Update the baseline title and storyboard table with the confirmed node revision. */
export function configureTool(snapshot: CanvasSnapshot, action: ConfigureToolAction): EditOperation[] {
  const node = editableTool(snapshot, action.id)
  const data: JsonObject = {}
  if (action.title !== undefined) {
    if (typeof action.title !== 'string' || action.title.length > MAX_TITLE_LENGTH)
      throw new CollaborationError('INVALID_ARGUMENT', '节点名称过长')
    const checked = validateNodeTitle({ existingNodes: allCanvasItems(snapshot.graph).nodes, nodeId: node.id, nextTitle: action.title })
    if (!checked.ok) throw new CollaborationError('INVALID_ARGUMENT', checked.reason === 'duplicate' ? '画布中已存在同名节点' : '请输入节点名称')
    if (checked.title !== node.data.title) data.title = checked.title
  }
  if (action.table !== undefined) {
    const table = readStoryboardTable(action.table)
    if (node.type !== 'storyboardTool' || !table)
      throw new CollaborationError('INVALID_ARGUMENT', '分镜表格无效')
    if (JSON.stringify(table) !== JSON.stringify(node.data.table)) data.table = cleanJson(table)
  }
  if (!Object.keys(data).length) return []
  const revision = snapshot.nodeRevisions[node.id]
  if (!revision) throw new CollaborationError('VERSION_CONFLICT', '节点版本缺失，请重新读取')
  return [{ type: 'patchNode', nodeId: node.id, nodeRevision: revision, patch: { data }, removePaths: [] }]
}

/** Validate material URLs received from the asset service or upload registration.
 * @param value - Registered material URL.
 * @returns The validated URL.
 */
export function validateCanvasMaterialUrl(value: string): string {
  if (typeof value !== 'string' || !value || value.length > MAX_CONTENT_LENGTH || value.trim() !== value)
    throw new CollaborationError('INVALID_ARGUMENT', '素材地址无效')
  try {
    const parsed = new URL(value)
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname || parsed.username || parsed.password)
      throw new Error('unsupported material URL')
  } catch {
    throw new CollaborationError('INVALID_ARGUMENT', '素材地址无效')
  }
  return value
}

/** Basic-node subset of baseline nodeCreation. Server-owned product and task state never enter the command. */
export function createBasicNode(snapshot: CanvasSnapshot, action: CreateAction, catalog: ModelCatalog): EditOperation {
  const { nodeType: type, position } = action
  if (!STANDARD_NODE_TYPES.includes(type) || !Number.isFinite(position.x) || !Number.isFinite(position.y))
    throw new CollaborationError('INVALID_ARGUMENT', '节点类型或坐标无效')
  const existing = allCanvasItems(snapshot.graph).nodes
  if (action.nodeId !== undefined && (!/^[a-zA-Z0-9_-]{1,64}$/.test(action.nodeId) || existing.some(node => node.id === action.nodeId)))
    throw new CollaborationError('INVALID_ARGUMENT', '节点编号无效或已存在')
  if (action.content?.type === 'text' && (type !== 'text' || typeof action.content.value !== 'string' || !action.content.value || action.content.value.length > MAX_CONTENT_LENGTH))
    throw new CollaborationError('INVALID_ARGUMENT', '文本内容无效')
  if (action.content?.type === 'media') {
    if (!['image', 'video', 'audio'].includes(type)) throw new CollaborationError('INVALID_ARGUMENT', '素材类型与节点不匹配')
    validateCanvasMaterialUrl(action.content.url)
  }
  const node: Node = applyEmptyMediaNodeDimensions(util.createNode(catalog.modelsMap, { type, position }, catalog.modelNodePermission))
  if (action.nodeId) node.id = action.nodeId
  const [named]: Node[] = assignNodeTitles({ existingNodes: existing, nodesToAdd: [node], mode: 'auto' })
  const data: JsonObject = {}
  const extra: JsonObject = {}
  for (const field of ['title', 'params', 'value', 'titleStyle', 'dimensionMeta', 'type']) {
    if (named.data[field] != null) data[field] = cleanJson(named.data[field])
  }
  if (action.content?.type === 'text') data.value = action.content.value
  if (action.content?.type === 'media') {
    data.value = action.content.url
    data.type = 'upload'
    const params = data.params
    data.params = { ...(params && typeof params === 'object' && !Array.isArray(params) ? params : {}), prompt: '' }
  }
  for (const field of ['measured', 'width', 'height'] as const) {
    if (named[field] != null) extra[field] = cleanJson(named[field])
  }
  return { type: 'createNode', nodeId: named.id, nodeType: type, position: { x: position.x, y: position.y }, data, extra }
}

/** Build one revision-checked media replacement, leaving unrelated node fields untouched.
 * @param snapshot - Confirmed graph and revisions.
 * @param id - Target media node identifier.
 * @param url - Registered material URL.
 * @returns The replacement operation, or an empty list when the URL is unchanged.
 */
export function planMaterialChange(snapshot: CanvasSnapshot, id: string, url: string): EditOperation[] {
  const node = editableMedia(snapshot, id)
  validateCanvasMaterialUrl(url)
  const revision = snapshot.nodeRevisions[id]
  if (!revision) throw new CollaborationError('INVALID_ARGUMENT', '画布对象版本缺失，请重新读取')
  if (node.data.value === url) return []
  const params: JsonObject = { prompt: '' }
  let previous = typeof node.data.value === 'string' ? node.data.value : ''
  const oldParams = node.data.params
  if (!previous && oldParams && typeof oldParams === 'object' && !Array.isArray(oldParams)) {
    const change = oldParams.imageFileChange
    if (change && typeof change === 'object' && !Array.isArray(change) && change.url === '' && typeof change.id === 'string' && change.id && typeof change.previousUrl === 'string') previous = change.previousUrl
  }
  if (node.type === 'image' && previous) params.imageFileChange = { id: crypto.randomUUID(), previousUrl: previous, url }
  return [{ type: 'patchNode', nodeId: id, nodeRevision: revision,
    patch: { data: { value: url, type: 'upload', params } }, removePaths: [] }]
}

export function editableMedia(snapshot: CanvasSnapshot, id: string): CanvasNode {
  const node = snapshot.graph.nodes.find(item => item.id === id)
  if (!node || !['image', 'video', 'audio'].includes(node.type) || node.editable === false || node.data.type === 'tool')
    throw new CollaborationError('READ_ONLY', '当前节点不支持编辑素材或参数')
  const task = node.data.taskInfo
  if (task && typeof task === 'object' && !Array.isArray(task) && task.status === 'running')
    throw new CollaborationError('NODE_RUNNING', '节点正在生成')
  return node
}

// Baseline nativeNodeDelta uses JSON pointers for keys removed by a model switch.
function removedFields(previous: Json | undefined, next: Json, basePath: string): string[] {
  if (!previous || typeof previous !== 'object' || Array.isArray(previous) || !next || typeof next !== 'object' || Array.isArray(next)) return []
  return Object.entries(previous).flatMap(([key, value]) => {
    const path = basePath + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1')
    return Object.hasOwn(next, key) ? removedFields(value, next[key], path) : [path]
  })
}

/** Validate against the resident catalog and the confirmed graph, never against iframe-provided node data. */
export function configureMedia(snapshot: CanvasSnapshot, action: ConfigureAction, catalog: ModelCatalog): EditOperation[] {
  const current = editableMedia(snapshot, action.id)
  const { changes, configuration } = action
  if (!changes && !configuration) throw new CollaborationError('INVALID_ARGUMENT', '请选择要修改的参数')
  const state: AgentNodeState = { ...catalog, ...allCanvasItems(snapshot.graph) }
  const node = structuredClone(current)
  const configured = configuration ? resolveAgentNodeConfiguration(state, node, configuration) : undefined
  const edited = changes ? resolveAgentNodePatch(state, { ...node, data: { ...node.data, ...configured?.data } }, changes) : undefined
  const update = { ...configured, ...edited, data: { ...configured?.data, ...edited?.data } }
  if (current.data.modelParamsReadOnly === true && update.data.params !== undefined) {
    const before = current.data.params
    const after = update.data.params
    const withoutPrompt = (value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value
      return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'prompt'))
    }
    if (JSON.stringify(withoutPrompt(before)) !== JSON.stringify(withoutPrompt(after)))
      throw new CollaborationError('READ_ONLY', '模型参数只读')
  }
  const patch: JsonObject = {}
  const data: JsonObject = {}
  const removePaths: string[] = []
  for (const field of ['width', 'height', 'measured'] as const) {
    if (update[field] !== undefined && JSON.stringify(update[field]) !== JSON.stringify(current[field]))
      patch[field] = cleanJson(update[field])
  }
  for (const field of ['title', 'params']) {
    const value = update.data[field]
    if (value === undefined || JSON.stringify(value) === JSON.stringify(current.data[field])) continue
    data[field] = cleanJson(value)
    removePaths.push(...removedFields(current.data[field], data[field], '/data/' + field))
  }
  if (Object.keys(data).length) patch.data = data
  if (!Object.keys(patch).length) return []
  return [{ type: 'patchNode', nodeId: current.id, nodeRevision: snapshot.nodeRevisions[current.id], patch, removePaths }]
}

/**
 * Include the baseline display size in the material command so peers need no follow-up revision.
 * @param operation The uncommitted creation or material replacement.
 * @param current Confirmed node whose short side should be retained during replacement.
 */
export async function sizeMaterial(operation: EditOperation, current?: CanvasNode): Promise<void> {
  if (operation.type !== 'createNode' && operation.type !== 'patchNode') return
  const data = operation.type === 'createNode' ? operation.data : operation.patch?.data
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.type !== 'upload' || typeof data.value !== 'string' || !data.value) return
  const policy = getMediaDimensionPolicy(operation.type === 'createNode' ? operation.nodeType : current?.type)
  if (!policy) return
  const intrinsic = await loadIntrinsicMediaDimensions(policy.mediaType, data.value)
  if (!intrinsic) return
  const prior = current && getCompleteMediaNodeDimensions(current)
  const dimensions = resolveMediaNodeDimensions(intrinsic, policy, prior)
  if (!dimensions) return
  data.dimensionMeta = { sourceValue: data.value, status: 'valid', mode: 'auto' }
  if (operation.type === 'createNode') operation.extra = { ...operation.extra, ...dimensions }
  else operation.patch = { ...operation.patch, ...dimensions }
}
