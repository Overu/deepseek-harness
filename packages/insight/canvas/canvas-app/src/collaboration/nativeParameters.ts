import { calculateAspectRatioNodeDimensions } from '@/components/canvasFlow/utils/mediaDimensions'
import { validateNodeTitle } from '@/components/canvasFlow/utils/nodeNaming'
import { buildMediaNodeParamState, isMediaInputParamValueValid, applyMediaModelTypeChange, creareDefaultParamsV2, resolveParamsOnModelChange, type V2ModelsMap } from '@/components/canvasFlow/utils/mediaNodeModelUtil'
import { isModelSelectable } from '@/components/canvasFlow/utils/modelPermission'
import util from '@/components/canvasFlow/utils/util'
import { MAX_CONTENT_LENGTH, MAX_TITLE_LENGTH } from '../../../src/shared/canvas-agent-protocol'
import { allCanvasItems, findCanvasNode } from './graph'
import { editableTool, isCanvasToolType, type ModelCatalog } from './nativeMedia'
import { readStoryboardTable } from './toolTable'
import { readOcr } from './toolOcr'
import { CollaborationError, type CanvasSnapshot, type EditOperation, type Json, type JsonObject } from './protocol'

/** Edits made by the native node controls, applied in the order observed. */
export type NativeParameterEdit = { key: string; value: unknown } | { cascade: Record<string, unknown> } |
  { tool: JsonObject } | { title: string } | { titleStyle: unknown } | { prompt: string }

const invalid = (message: string): never => { throw new CollaborationError('INVALID_ARGUMENT', message) }
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const validKey = (key: string) => key.length > 0 && key.length <= 128 && !['__proto__', 'prototype', 'constructor'].includes(key)
function mergeDefaults(previous: Record<string, unknown>, defaults: Record<string, unknown>): Record<string, unknown> {
  const result = { ...previous }
  for (const [key, value] of Object.entries(defaults)) {
    if (value === undefined) continue
    const old = result[key]
    result[key] = object(value) && object(old) ? mergeDefaults(old, value) : value
  }
  return result
}
function json(value: unknown, depth = 0): Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (depth >= 20) return invalid('节点参数嵌套过深')
  if (Array.isArray(value)) return value.map(item => json(item, depth + 1))
  if (object(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const result: JsonObject = {}
    for (const [key, item] of Object.entries(value)) {
      if (!validKey(key)) return invalid('节点参数名称无效')
      result[key] = json(item, depth + 1)
    }
    return result
  }
  return invalid('节点参数不是有效 JSON')
}

const fields: Record<string, readonly string[]> = {
  poseTool: ['createMode'],
  highDefinitionTool: ['resolution'], highDefinitionVideoTool: ['resolution'],
  textRedrawTool: ['resolution', 'editTexts'],
  imageInpaintTool: ['prompt', 'resolution'],
  imageLayoutTool: ['model', 'num_layers', 'resolution', 'layerPrompt'],
  multiViewTool: ['horizontalAngle', 'verticalAngle', 'zoom'],
  sizeAdaptTool: ['imageParam'],
  panoramaTool: ['prompt', 'modelType', 'resolution'],
  audioClipTool: ['audioStartSecond', 'audioEndSecond'],
  videoClipTool: ['videoStartSecond', 'videoEndSecond'],
  videoProcessTool: ['algorithmTaskType', 'modelId', 'resolution', 'duration', 'prompt', 'aspectRatio'],
  poseTransVideoTool: ['modelId', 'resolution', 'aspect_ratio', 'personReplacement', 'prompt'],
  imageLipSyncTool: ['mode', 'modelId', 'resolution', 'prompt', 'audioStartSecond', 'audioEndSecond', 'selectedCharacterIndexes'],
  storyboardTool: ['table', 'aspectRatio', 'storyboardParams', 'mode', 'prompt'],
}

/** Plan native form edits against a confirmed node and preserve unrelated node fields. */
export function planNativeParameters(
  snapshot: CanvasSnapshot,
  id: string,
  edits: NativeParameterEdit[],
  catalog: ModelCatalog,
): EditOperation[] {
  const node = findCanvasNode(snapshot.graph, id)
  const tool = node && isCanvasToolType(node.type)
  if (tool) {
    editableTool(snapshot, id)
    if (!snapshot.graph.nodes.some(real => real.id === id)) return invalid('无法编辑虚拟工具节点')
  }
  if (!node || (!tool && !['text', 'image', 'video', 'audio'].includes(node.type)) || node.editable === false || node.data.type === 'tool')
    throw new CollaborationError('READ_ONLY', '当前节点不可编辑')
  const task = node.data.taskInfo
  if (task && typeof task === 'object' && !Array.isArray(task) && task.status === 'running')
    throw new CollaborationError('NODE_RUNNING', '节点正在生成')
  const revision = snapshot.nodeRevisions[id]
  if (!revision) throw new CollaborationError('VERSION_CONFLICT', '节点版本缺失，请重新读取')
  if (!Array.isArray(edits) || !edits.length || edits.length > 512) return invalid('节点参数修改无效')
  const previous = node.data.params
  if (previous != null && !object(previous)) return invalid('节点参数无法安全修改')
  let params: Record<string, unknown> = { ...previous }
  const data: JsonObject = {}
  let parametersChanged = false
  const models = catalog.modelsMap as V2ModelsMap
  const userMedia = node.data.type === 'upload'
  for (const edit of edits) {
    if ('title' in edit) {
      if (typeof edit.title !== 'string' || edit.title.length > MAX_TITLE_LENGTH) return invalid('节点名称过长')
      const result = validateNodeTitle({ existingNodes: allCanvasItems(snapshot.graph).nodes, nodeId: id, nextTitle: edit.title })
      if (!result.ok) return invalid(result.reason === 'duplicate' ? '画布中已存在同名节点' : '请输入节点名称')
      if (result.title !== node.data.title) data.title = result.title
      else delete data.title
    } else if ('titleStyle' in edit) {
      if (!object(edit.titleStyle)) return invalid('标题样式无效')
      const style = json(edit.titleStyle)
      if (!object(style)) return invalid('标题样式无效')
      const existing = object(data.titleStyle) ? data.titleStyle : object(node.data.titleStyle) ? node.data.titleStyle : {}
      const next = { ...existing, ...style } as JsonObject
      if (JSON.stringify(next) !== JSON.stringify(node.data.titleStyle ?? {})) data.titleStyle = next
      else delete data.titleStyle
    } else if ('tool' in edit) {
      if (!tool || !object(edit.tool)) return invalid('工具节点参数无效')
      for (const [key, raw] of Object.entries(edit.tool)) {
        if (!fields[node.type]?.includes(key)) return invalid('该工具不支持此参数')
        const value = json(raw)
        if (key === 'table') {
          if (!readStoryboardTable(value)) return invalid('分镜表格无效')
          data.table = value
        } else if (key === 'editTexts') {
          const info = readOcr(node.data.ocrInfo)
          if (!info?.result || !Array.isArray(value) || value.length !== info.result.editTexts.length ||
            !value.every(text => typeof text === 'string' && text.length <= MAX_CONTENT_LENGTH)) return invalid('文字识别结果已变化')
          data.ocrInfo = { taskId: info.taskId, result: { editTexts: value } }
        } else {
          if (key === 'prompt' && (typeof value !== 'string' || value.length > MAX_CONTENT_LENGTH)) return invalid('提示词无效')
          if (node.type === 'storyboardTool' && key === 'mode' && !['custom', 'gen_script', 'video_understand'].includes(String(value))) return invalid('分镜模式无效')
          if (key === 'imageParam' || key === 'layerPrompt' || key === 'storyboardParams' ? !object(value) : key === 'selectedCharacterIndexes' ?
            !Array.isArray(value) || !value.every(n => Number.isSafeInteger(n) && Number(n) >= 0) :
            value === null || typeof value === 'object') return invalid('工具参数无效')
          const changes = object(data.params) ? data.params : {}
          data.params = { ...changes, [key]: value }
        }
      }
    } else {
      if (tool) return invalid('请使用工具节点参数')
      if (node.data.modelParamsReadOnly === true && !('prompt' in edit) && !('key' in edit && edit.key === 'prompt') &&
          !('cascade' in edit && Object.keys(edit.cascade).every(key => key === 'prompt')))
        throw new CollaborationError('READ_ONLY', '模型参数只读')
      if (userMedia) throw new CollaborationError('READ_ONLY', '上传素材不支持生成参数')
      parametersChanged = true
      if ('prompt' in edit) {
        if (typeof edit.prompt !== 'string' || edit.prompt.length > MAX_CONTENT_LENGTH) return invalid('提示词无效')
        params.prompt = edit.prompt
      } else if ('cascade' in edit) {
        if (!object(edit.cascade)) return invalid('节点参数无效')
        const changes = json(edit.cascade)
        if (!object(changes)) return invalid('节点参数无效')
        params = { ...params, ...changes }
      } else {
        if (!validKey(edit.key)) return invalid('节点参数名称无效')
        const value = json(edit.value)
        if ((edit.key === 'model' || edit.key === 'modelType') && typeof value !== 'string') return invalid('模型或模式无效')
        if (edit.key === 'model' && typeof value === 'string' && !isModelSelectable(catalog.modelNodePermission, node.type, value))
          return invalid('当前账号没有模型使用权限')
        if (node.type === 'text' && edit.key === 'model' && typeof value === 'string') {
          const textModels: unknown = catalog.modelsMap.text
          if (!Array.isArray(textModels) || !textModels.some((model: unknown) => object(model) && model.value === value)) return invalid('模型未配置')
          params = { ...mergeDefaults(params, util.createDefaultParams(catalog.modelsMap, node.type, value, catalog.modelNodePermission)), prompt: params.prompt ?? '' }
        } else if ((node.type === 'image' || node.type === 'video') && edit.key === 'modelType' && typeof value === 'string') {
          if (!models[node.type]?.some(mode => mode.value === value)) return invalid('生成模式未配置')
          params = applyMediaModelTypeChange(models, node.type, value, params)
        } else if ((node.type === 'image' || node.type === 'video') && edit.key === 'model' && typeof value === 'string') {
          if (!models[node.type]?.some(mode => mode.params.some(model => String(model.value) === value))) return invalid('模型未配置')
          params = mergeDefaults(params, resolveParamsOnModelChange(models, node.type, value, params, catalog.modelNodePermission))
        } else if (node.type === 'audio' && (edit.key === 'model' || edit.key === 'modelType') && typeof value === 'string') {
          const mode = edit.key === 'modelType' ? value : String(params.modelType ?? '')
          const match = models.audio?.find(item => item.value === mode)
          if (!match || !match.params.length || (edit.key === 'model' && !match.params.some(model => String(model.value) === value)) ||
              (edit.key === 'modelType' && !match.params.some(model => isModelSelectable(catalog.modelNodePermission, 'audio', String(model.value)))))
            return invalid('音频模型或模式未配置')
          const defaults = creareDefaultParamsV2(models, node.type, mode, edit.key === 'model' ? value : undefined, catalog.modelNodePermission)
          params = { ...mergeDefaults(params, defaults), prompt: params.prompt ?? '' }
        } else if (node.type === 'audio' && object(value) && object(params[edit.key])) {
          const previousValue = params[edit.key]
          if (!object(previousValue)) return invalid('节点参数无效')
          params[edit.key] = { ...previousValue, ...value }
        } else params[edit.key] = value
      }
    }
  }
  if (parametersChanged && (node.type === 'image' || node.type === 'video') && models[node.type]?.length) {
    const { inputParams } = buildMediaNodeParamState(models, node.type, params, catalog.modelNodePermission)
    for (const { key, schema } of inputParams) {
      if (!schema || (object(previous) && Object.is(previous[key], params[key]))) continue
      if (!isMediaInputParamValueValid(schema, params[key])) return invalid('参数 ' + key + ' 不符合当前模型的类型、范围或步长')
    }
  }
  if (parametersChanged && JSON.stringify(params) !== JSON.stringify(previous ?? {})) data.params = json(params)
  const patch: JsonObject = {}
  if (Object.keys(data).length) patch.data = data
  if ((node.type === 'image' || node.type === 'video') && !node.data.value && !node.data.tempFile && parametersChanged && params.aspect_ratio !== (object(previous) ? previous.aspect_ratio : undefined)) {
    const dimensions = calculateAspectRatioNodeDimensions(String(params.aspect_ratio || ''), typeof node.width === 'number' ? node.width : 400, typeof node.height === 'number' ? node.height : 400)
    if (dimensions) Object.assign(patch, dimensions)
  }
  if (!Object.keys(patch).length) return []
  return [{ type: 'patchNode', nodeId: id, nodeRevision: revision, patch, removePaths: [] }]
}
