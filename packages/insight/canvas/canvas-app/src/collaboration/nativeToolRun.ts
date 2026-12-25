import { trackToolResults, type ToolResident } from './toolRecovery'
import { pictureInput, publishMask, type NativePictureRequest } from './pictureRun'
import { buildImageLayerInput } from './imageLayerInput'
import { buildOcrInput, buildTextRedrawInput } from './textRedrawInput'
import { buildCharacterInput, buildMotionInput, motionDuration } from './motionInput'

export type NativeToolRequest = NativePictureRequest | { kind: 'ocr' } | { kind: 'characters' }
import util from '@/components/canvasFlow/utils/util'
import { createBasicNode, validateCanvasMaterialUrl } from './nativeMedia'
import { allCanvasItems } from './graph'
import { conflict } from './nativeGraph'
import { canonicalJson, CollaborationError, type CanvasSnapshot, type EditOperation, type JsonObject } from './protocol'
import { toolPending, type CanvasToolRuns, type ToolQuote, type ToolRecord } from './toolRuns'
import type { ToolLease } from './specialty'

const types = { textRedrawTool: 'TEXT_REDRAWING_IMAGE_GENERATION', imageLipSyncTool: 'IMAGE_LIP_SYNC', poseTransVideoTool: 'POSE_TRANS_VIDEO', imageInpaintTool: 'PARTIAL_REDRAWING', sizeAdaptTool: 'IMAGE_SIZE_ADAPTATION',
  imageLayoutTool: 'IMAGE_LAYERING', highDefinitionTool: 'IMAGE_UPSCALE', highDefinitionVideoTool: 'VIDEO_UPSCALE', multiViewTool: 'MULTI_ANGLES', panoramaTool: 'PANORAMA', storyboardTool: 'AI_STORYBOARD_GENERATION' } as const
type ToolKind = keyof typeof types
const isSupported = (type: string): type is ToolKind => Object.hasOwn(types, type)

export interface NativeToolState {
  active: boolean
  canExecute: boolean
  version: string
  status?: string
}

/** A quote is bound to the same selected node, editing lease and confirmed version. */
export interface NativeToolSession {
  getState(): NativeToolState
  subscribe(listener: () => void): () => void
  recordActivity(): void
  quote(): Promise<ToolQuote>
  submit(quote: ToolQuote): Promise<void>
  refresh(): Promise<void>
  close(): Promise<void>
  reportError(error: unknown): void
}

/** Whether the node has a task implementation that uses the shared command protocol. */
export function supportsNativeToolRun(type: string): boolean { return isSupported(type) && type !== 'imageInpaintTool' && type !== 'sizeAdaptTool' && type !== 'storyboardTool' }

function buildInput(snapshot: CanvasSnapshot, id: string, request?: NativeToolRequest, duration?: number) {
  const node = snapshot.graph.nodes.find(candidate => candidate.id === id)
  if (!node || !isSupported(node.type)) throw new CollaborationError('INVALID_ARGUMENT', '此工具暂不支持协同执行')
  for (const info of [node.data.taskInfo, node.data.ocrInfo, node.data.characterInfo, node.data.storyboardInfo]) {
    if (info && typeof info === 'object' && !Array.isArray(info) && info.status === 'running')
      throw new CollaborationError('NODE_BUSY', '请等待当前任务完成')
  }
  if (request?.kind === 'ocr') return { type: 'TEXT_REDRAWING_OCR', nodeId: id, data: buildOcrInput(snapshot, id) }
  if (request?.kind === 'characters') return { type: 'SEARCH_CHARACTER', nodeId: id, data: buildCharacterInput(snapshot, id) }
  const { images, videos, texts } = util.getSourceMap(snapshot.graph.nodes, snapshot.graph.edges, id)
  const params = node.data.params && typeof node.data.params === 'object' && !Array.isArray(node.data.params) ? node.data.params : {}
  let data: JsonObject
  if (node.type === 'imageInpaintTool' || node.type === 'sizeAdaptTool') {
    data = pictureInput(snapshot, id, request)
  } else if (request) throw conflict()
  else if (node.type === 'textRedrawTool') data = buildTextRedrawInput(snapshot, id)
  else if (node.type === 'imageLipSyncTool' || node.type === 'poseTransVideoTool') data = buildMotionInput(snapshot, id, duration)
  else if (node.type === 'imageLayoutTool') {
    data = buildImageLayerInput(snapshot, id)
  } else if (node.type === 'storyboardTool') {
    const mode = params.mode ?? 'custom'
    if (!['custom', 'gen_script', 'video_understand'].includes(String(mode)) || (params.model && params.model !== 'AI_STORYBOARD_GENERATION'))
      throw new CollaborationError('INVALID_ARGUMENT', '分镜模式或模型无效')
    const imageUrlList = images.map(item => item.value).filter((value): value is string => typeof value === 'string' && !!value.trim())
    const videoUrlList = videos.map(item => item.value).filter((value): value is string => typeof value === 'string' && !!value.trim())
    const prompt = [params.prompt, ...texts.map(text => text.value)].filter((value): value is string => typeof value === 'string' && !!value.trim()).map(value => value.trim()).join('。')
    imageUrlList.forEach(validateCanvasMaterialUrl); videoUrlList.forEach(validateCanvasMaterialUrl)
    if ((mode === 'gen_script' && (imageUrlList.length || videoUrlList.length || !prompt)) ||
        (mode === 'video_understand' && (imageUrlList.length || texts.length || !videoUrlList.length)) ||
        (mode === 'custom' && !prompt)) throw new CollaborationError('INVALID_ARGUMENT', '请核对分镜模式与输入素材')
    data = mode === 'gen_script' ? { type: mode, prompt } : mode === 'video_understand' ? { type: mode, videoUrlList } : { type: mode, prompt, imageUrlList, videoUrlList }
  } else if (node.type === 'panoramaTool') {
    const modelType = params.modelType ?? 'text_to_image', resolution = params.resolution ?? '2K'
    if ((modelType !== 'text_to_image' && modelType !== 'image_editing') || typeof resolution !== 'string' || !['1K', '2K', '4K'].includes(resolution))
      throw new CollaborationError('INVALID_ARGUMENT', '请选择有效的全景模式和分辨率')
    const imageUrls = images.map(image => image.value).filter((value): value is string => typeof value === 'string' && !!value.trim())
    if ((modelType === 'text_to_image' && imageUrls.length) || (modelType === 'image_editing' && imageUrls.length !== 1))
      throw new CollaborationError('INVALID_ARGUMENT', '全景模式与输入图片不匹配')
    imageUrls.forEach(validateCanvasMaterialUrl)
    const prompt = [params.prompt, ...texts.map(text => text.value)].filter((value): value is string => typeof value === 'string' && !!value.trim()).map(value => value.trim()).join('。')
    if (modelType === 'text_to_image' && !prompt) throw new CollaborationError('INVALID_ARGUMENT', '请输入全景提示词')
    data = { type: modelType, prompt, imageUrlList: imageUrls, imageParam: { resolution } }
  } else if (node.type === 'highDefinitionTool') {
    const source = images[0]?.value
    if (typeof source !== 'string' || !source.trim()) throw new CollaborationError('INVALID_ARGUMENT', '请先连接素材节点')
    validateCanvasMaterialUrl(source)
    const resolution = params.resolution ?? '2K'
    if (typeof resolution !== 'string' || !['2K', '4K', '6K'].includes(resolution)) throw new CollaborationError('INVALID_ARGUMENT', '请选择有效的高清分辨率')
    data = { imageUrlList: [source], imageParam: { resolution } }
  } else if (node.type === 'highDefinitionVideoTool') {
    const source = videos[0]?.value
    if (typeof source !== 'string' || !source.trim()) throw new CollaborationError('INVALID_ARGUMENT', '请先连接素材节点')
    validateCanvasMaterialUrl(source)
    const resolution = params.resolution ?? '720p'
    if (typeof resolution !== 'string' || !['720p', '1080p', '1440p', '2160p'].includes(resolution)) throw new CollaborationError('INVALID_ARGUMENT', '请选择有效的视频分辨率')
    data = { videoUrlList: [source], videoParams: { resolution } }
  } else {
    const source = images[0]?.value
    if (typeof source !== 'string' || !source.trim()) throw new CollaborationError('INVALID_ARGUMENT', '请先连接素材节点')
    validateCanvasMaterialUrl(source)
    const zoom = params.zoom ?? 5, horizontalAngle = params.horizontalAngle ?? 360, verticalAngle = params.verticalAngle ?? 0
    if (![zoom, horizontalAngle, verticalAngle].every(value => typeof value === 'number' && Number.isFinite(value)))
      throw new CollaborationError('INVALID_ARGUMENT', '多视角参数无效')
    const angle = typeof horizontalAngle === 'number' && horizontalAngle > 0 ? horizontalAngle : Number(horizontalAngle) + 360
    data = { imageUrlList: [source], imageParam: { zoom, horizontalAngle: angle, verticalAngle } }
  }
  return { type: types[node.type], nodeId: id, data }
}

function outputPlan(lease: ToolLease, outputId: string, edgeId: string) {
  const snapshot = lease.snapshot()
  const { nodes, edges } = allCanvasItems(snapshot.graph)
  const tool = nodes.find(item => item.id === lease.id)
  if (!tool || !isSupported(tool.type)) throw conflict()
  const position = { ...tool.position }
  let parent = tool.parentId
  const visited = new Set([tool.id])
  while (typeof parent === 'string' && parent) {
    if (visited.has(parent)) throw conflict()
    visited.add(parent)
    const group = nodes.find(item => item.id === parent && item.type === 'group')
    if (!group) throw conflict()
    position.x += group.position.x; position.y += group.position.y; parent = group.parentId
  }
  position.x += (typeof tool.width === 'number' && tool.width > 0 ? tool.width : 400) + 450
  const media = ['highDefinitionVideoTool', 'imageLipSyncTool', 'poseTransVideoTool'].includes(tool.type) ? 'video' : 'image'
  const output = createBasicNode(snapshot, { type: 'create', nodeType: media, position, nodeId: outputId }, lease.catalog())
  if (output.type !== 'createNode' || edges.some(edge => edge.id === edgeId)) throw conflict()
  output.data.type = 'tool'
  const edge: EditOperation = { type: 'createEdge', edgeId, sourceNodeId: tool.id, targetNodeId: outputId,
    sourceHandle: `${media}_source`, targetHandle: `${media}_target`, extra: {} }
  return [output, edge]
}

/** Recover and execute supported external tasks from the resident canvas service. */
export function createNativeToolRuns(api: CanvasToolRuns | undefined, resident: ToolResident, submitting = new Set<string>()) {
  const supported = new Set<string>([...Object.values(types), 'TEXT_REDRAWING_OCR', 'SEARCH_CHARACTER'])
  const records = () => api?.records().filter(record => supported.has(record.intent.payload.type)) ?? []
  const pending = (id: string) => records().some(record => record.intent.payload.nodeId === id && toolPending(record))
  const refresh = trackToolResults(api, resident, records, submitting)
  function open(lease: ToolLease, editor?: NativeToolRequest): NativeToolSession {
    const request = editor && (editor.kind === 'extension' ? structuredClone(editor) : { ...editor })
    if (!api) throw new CollaborationError('READ_ONLY', '当前连接不支持工具执行')
    const manager = api, id = lease.id
    const initial = lease.snapshot().graph.nodes.find(node => node.id === id)
    if (!initial || !isSupported(initial.type)) throw new CollaborationError('INVALID_ARGUMENT', '此工具暂不支持协同执行')
    let quotedInput: string | undefined
    let closed = false, approved: ToolQuote | undefined, cached: NativeToolState | undefined
    const check = (version: string) => {
      if (closed) throw conflict()
      lease.assertActive()
      if (lease.snapshot().collaborationVersion !== version || !lease.snapshot().permissions.canExecute) throw conflict()
    }
    const busy = () => submitting.has(id) || pending(id)
    let duration: number | undefined
    const task = () => buildInput(lease.snapshot(), id, request, duration)
    const state = () => {
      try {
        const version = lease.snapshot().collaborationVersion
        check(version)
        const record = records().filter(item => item.intent.payload.nodeId === id).at(-1)
        const status = record && toolPending(record) ? (record.accepted ? '任务进行中' : '任务提交结果待确认') : undefined
        const next = { active: true, canExecute: !busy(), version, status }
        if (!cached || JSON.stringify(cached) !== JSON.stringify(next)) cached = next
      } catch { if (!cached || cached.active) cached = { active: false, canExecute: false, version: '', status: '编辑权已变化，请重新选择节点' } }
      return cached
    }
    return {
      getState: state, subscribe: lease.subscribe, reportError: lease.reportError,
      recordActivity: () => { if (!closed) lease.recordActivity() },
      async quote() {
        const version = lease.snapshot().collaborationVersion
        approved = undefined; check(version)
        if (busy()) throw conflict()
        if (!request && (initial.type === 'imageLipSyncTool' || initial.type === 'poseTransVideoTool')) {
          duration = await motionDuration(lease.snapshot(), id)
          check(version)
          if (busy()) throw conflict()
        }
        const input = task()
        const quote = await manager.quote({ ...input, expectedCanvasVersion: version })
        check(version)
        quotedInput = canonicalJson(input)
        approved = structuredClone(quote)
        return quote
      },
      async submit(quote) {
        if (!approved?.can_submit || canonicalJson(quote) !== canonicalJson(approved) || busy()) throw conflict()
        const limit = approved; approved = undefined; check(limit.canvas_version)
        const input = task()
        if (canonicalJson(input) !== quotedInput) throw conflict()
        if (input.type === 'PANORAMA' || input.type === 'TEXT_REDRAWING_OCR' || input.type === 'SEARCH_CHARACTER' || input.type === 'AI_STORYBOARD_GENERATION') {
          let record: ToolRecord | undefined
          submitting.add(id)
          try {
            const snapshot = lease.snapshot(), version = snapshot.collaborationVersion
            const ids = [
              id,
              ...snapshot.graph.edges
                .filter(edge => edge.target === id && snapshot.graph.nodes.some(node => node.id === edge.source))
                .map(edge => edge.source),
            ]
            await lease.execute(ids, () => check(version), async (verify) => {
              verify()
              if (canonicalJson(task()) !== canonicalJson(input)) throw conflict()
              const final = await manager.quote({ ...input, expectedCanvasVersion: version })
              verify()
              if (
                !final.can_submit ||
                  final.billing_account_id !== limit.billing_account_id ||
                  final.discounted_points > limit.discounted_points
              )
                throw new CollaborationError('PRICE_CHANGED', '费用或付款账号已变化，请重新试算')
              record = await manager.prepare({ ...input, expectedCanvasVersion: version }, final)
              const accepted = await manager.send(record, lease.session, verify)
              if (!accepted.accepted) throw conflict()
            })
            await resident.recover(); resident.balance()
          } catch (error) {
            const settled = record && await manager.resolve(record, true).catch(() => null)
            if (settled?.accepted) { await resident.recover(); resident.balance(); return }
            throw error
          } finally { submitting.delete(id); resident.notify() }
          return
        }
        const outputId = crypto.randomUUID(), edgeId = crypto.randomUUID()
        const operations = outputPlan(lease, outputId, edgeId)
        let record: ToolRecord | undefined, outputVersion: string | undefined
        submitting.add(id)
        try {
          await lease.commit(operations)
          outputVersion = lease.snapshot().collaborationVersion
          const version = outputVersion, snapshot = lease.snapshot()
          if (!snapshot.graph.nodes.some(node => node.id === outputId && node.data.type === 'tool' && !node.data.value) ||
              !snapshot.graph.edges.some(edge => edge.id === edgeId && edge.source === id && edge.target === outputId) ||
              canonicalJson(task()) !== canonicalJson(input)) throw conflict()
          const ids = [
            id,
            outputId,
            ...snapshot.graph.edges
              .filter(edge => edge.target === id && snapshot.graph.nodes.some(node => node.id === edge.source))
              .map(edge => edge.source),
          ]
          await lease.execute(ids, () => check(version), async (verify) => {
            verify()
            const extra = request?.kind === 'inpaint' ? await publishMask(lease, request, verify) : {}
            verify()
            const payload = { ...input, expectedCanvasVersion: version, data: { ...input.data, ...extra, childNodeIds: [outputId] } }
            const final = await manager.quote(payload)
            verify()
            if (
              !final.can_submit ||
                final.billing_account_id !== limit.billing_account_id ||
                final.discounted_points > limit.discounted_points
            )
              throw new CollaborationError('PRICE_CHANGED', '费用或付款账号已变化，请重新试算')
            record = await manager.prepare(payload, final)
            const accepted = await manager.send(record, lease.session, verify)
            if (!accepted.accepted) throw conflict()
          })
          await resident.recover(); resident.balance()
        } catch (error) {
          const settled = record && await manager.resolve(record, true).catch(() => null)
          if (settled?.accepted) { await resident.recover(); resident.balance(); return }
          const snapshot = lease.snapshot()
          if ((!record || settled?.cancelled) && outputVersion && snapshot.collaborationVersion === outputVersion &&
              snapshot.nodeRevisions[outputId] === '0' && snapshot.edgeRevisions[edgeId] &&
              snapshot.graph.nodes.some(node => node.id === outputId && node.data.type === 'tool' && !node.data.value))
            await lease.commit([{ type: 'deleteNode', nodeId: outputId, nodeRevision: '0', expectedEdgeRevisions: { [edgeId]: snapshot.edgeRevisions[edgeId] } }])
          throw error
        } finally { submitting.delete(id); resident.notify() }
      },
      refresh,
      async close() { closed = true; approved = undefined },
    }
  }
  return { open, refresh }
}
