import type { Edge, Node } from '@xyflow/react'
import { CollaborationError } from './protocol'
import { v4 as uuid, v5 as stableUuid } from 'uuid'
import type { AddAssetListItem } from '@/api/asset'
import {
  type ImageLayeringTaskData,
  type ImageLayeringTaskListPage,
  type ImageLayeringTaskPsd,
  type ImageLayeringTaskResult,
} from './personalImageLayerApi'
import type { CanvasVersionNumber } from '@/api/workflow'
import { getCanvasViewBinding } from '../canvas-service-binding'
import { readDesktopIdentity } from '../desktop-identity'
import { personalImageLayerApi } from './personalImageLayerApi'
import { createConcurrencyLimiter } from '@/components/common/uploadFile/concurrency'

import {
  IMAGE_LAYER_ASSETS_UPDATED,
  isImageLayerPsdAsset,
  parseImageLayerPsd,
  type ImageLayerOutput,
  type ImageLayerPsdMetadata,
  type ImageLayerPsdPreviewLayer,
} from './personalImageLayerPsd'
import { assignNodeTitles, preserveNodeTitle } from '@/components/canvasFlow/utils/nodeNaming'
import util, { buildMediaToolOutputNodeData } from '@/components/canvasFlow/utils/util'
import type { ParamsContent } from '@/components/canvasFlow/utils/toolUtil'
import { IMAGE_LAYERING_MAX_PROMPT_LENGTH, type ImageLayeringInputSnapshot } from './imageLayerControls/imageLayoutParams'
import { readBoundPsdNode, readDeliveredLayerUrls } from './personalImageLayerDelivery'

const POLL_INTERVAL = 3000
const RECOVERY_PAGE_SIZE = 20
const MAX_RECOVERY_PAGES = 3
// TEXT 列上限是 65,535 字节，给服务端补齐字段与序列化保留空间。
const MAX_TASK_INPUT_BYTES = 60 * 1024
const PRE_DISPATCH_REJECTIONS = new Set(['INVALID_PARAMETER', '5002', '5008', '5010', 'BALANCE_NOT_ENOUGH'])
const EMPTY_RESULT = '本次未返回图层'
const PSD_UNAVAILABLE = '图层已生成，PSD 文件暂不可用。'
const PLACEHOLDER_MISMATCH = '分层结果与原占位节点不匹配，请查询原任务'
const PSD_MANIFEST_MISMATCH = 'PSD 图层清单与已保存的产物不匹配，现有产物已保留'

type Envelope<T> = { code?: string | number; data?: T; msg?: string }
type LayerNodeData = {
  title?: string
  value?: string
  product?: Array<{ value: string }>
  params?: { layerDelivery?: LayerDelivery; layerOutput?: ImageLayerOutput; __psd?: ImageLayerPsdMetadata } & Record<string, unknown>
  taskInfo?: { taskId?: string; status?: string; errorMsg?: string }
}

/** 节点 params.layerDelivery 的持久化记录。runId 在服务端给出 taskId 前就用于关联占位和恢复建单。 */
export type LayerDelivery = {
  runId: string
  canvasId: string
  nodeId: string
  placeholderId: string
  previousTaskId?: string
  taskId?: string
  input: ImageLayeringInputSnapshot
  phase: 'preparing' | 'checking' | 'running' | 'partial' | 'complete' | 'failed'
  /** 槽位记录代表曾经交付，用户删除节点后仍保留。 */
  outputIds: Record<string, string>
  psd?: ImageLayerPsdMetadata
  message?: string
}

export type ImageLayeringUiState = { busy: boolean; message?: string; canRetry?: boolean }
type TaskStartInput = { snapshot: ImageLayeringInputSnapshot; prompt: string }
type Scope = {
  canvasId: string
  nodeId: string
  actorUserId: string
  environment: string
  prepareNodes: (count: number) => Node[]
  canRun: (sourceImage: string) => boolean
  setUi: (state: ImageLayeringUiState) => void
}
type Graph = { nodes: Node[]; edges: Edge[] }
type GraphChanges = {
  addNodes?: Node[]
  updateNodes?: Array<{ id: string; data: Record<string, unknown> }>
  addEdges?: Edge[]
  deleteNodeIds?: string[]
}

const layerData = (node?: Node): LayerNodeData => (node?.data || {}) as LayerNodeData
const asErrorMessage = (error: unknown, fallback: string) => {
  if (!error || typeof error !== 'object') return fallback
  const value = error as { message?: string; msg?: string }
  return value.message || value.msg || fallback
}
const outputIdentity = (taskId: string, slot: number | 'psd') => stableUuid(`image-layering:${taskId}:${slot}`, stableUuid.URL)

const samePreviewLayers = (actual: ImageLayerPsdPreviewLayer[] | undefined, expected: ImageLayerPsdPreviewLayer[]) =>
  actual?.length === expected.length && actual.every((layer,
    index) => layer.slot === expected[index].slot && layer.url === expected[index].url)

/** 使用现有画布写队列和外部任务 API，管理单个分层工具的占位、轮询与交付。 */
export class ImageLayeringTaskController {
  private readonly abort = new AbortController()
  private timer?: ReturnType<typeof setTimeout>
  private locked = false
  private currentTaskId?: string
  private cover?: ImageLayerPsdMetadata
  private initialUnknown?: LayerDelivery

  private readonly binding = getCanvasViewBinding()
  private readonly api: ReturnType<typeof personalImageLayerApi>

  constructor(private readonly scope: Scope) {
    if (!this.binding || this.binding.canvasId !== scope.canvasId || this.binding.collaboration) throw new CollaborationError('LAYER_DELIVERY_FAILED', '画布状态已变化，请重新打开')
    this.api = personalImageLayerApi(this.binding, scope.actorUserId, scope.environment, this.abort.signal)
  }

  private state() { return this.binding!.store.getState() }
  private syncVersion(version: CanvasVersionNumber | undefined) {
    if (this.isCurrent() && version !== undefined) this.state().actions.setVersionNumber(version)
  }

  private get tool() {
    return this.state().nodes.find(node => node.id === this.scope.nodeId && node.type === 'imageLayoutTool')
  }

  private get delivery() {
    const delivery = layerData(this.tool).params?.layerDelivery
    return delivery?.canvasId === this.scope.canvasId && delivery.nodeId === this.scope.nodeId ? delivery : undefined
  }

  private isCurrent = () => {
    const state = this.state()
    return !this.abort.signal.aborted && getCanvasViewBinding() === this.binding && !this.binding!.collaboration
      && state.canvasId === this.scope.canvasId && !state.readOnly && Boolean(this.tool)
  }

  private assertWritable = () => {
    if (!this.isCurrent() || this.state().versionConflict) throw new CollaborationError('LAYER_DELIVERY_FAILED', '当前画布已不可写入，请刷新后查看本次任务')
  }

  private isTaskCurrent = (taskId: string) => {
    if (!this.isCurrent() || this.currentTaskId !== taskId) return false
    const delivery = this.delivery
    return delivery ? delivery.taskId === taskId : layerData(this.tool).taskInfo?.taskId === taskId
  }

  private setUi(state: ImageLayeringUiState) {
    if (this.isCurrent()) this.scope.setUi(state)
  }

  /**
   * 保存唯一占位后提交图像分层。
   * @param input 面板报价使用的原图参数快照和序列化后的完整提示词（含选区说明，UTF-16 长度不超过分层上限）。
   * @returns 当前作用域已受理的任务号。输入超限、执行中或受理状态待核对时返回 undefined，不再次建单。
   */
  async start({ snapshot, prompt }: TaskStartInput): Promise<string | undefined> {
    if (!this.isCurrent() || this.locked || this.initialUnknown || !this.scope.canRun(snapshot.sourceImage)) return
    const previous = this.delivery
    if (previous && ['preparing', 'checking', 'running'].includes(previous.phase)) return
    if (layerData(this.tool).taskInfo?.status === 'running' && previous?.phase !== 'failed') return
    if (prompt.length > IMAGE_LAYERING_MAX_PROMPT_LENGTH) return

    const placeholder = this.scope.prepareNodes(1)[0]
    if (!placeholder) {
      this.setUi({ busy: false, message: '创建输出节点失败，请重试' })
      return
    }
    const payload: ImageLayeringTaskData = {
      modelId: snapshot.modelId,
      mode: snapshot.mode,
      imageUrlList: [snapshot.sourceImage],
      resolution: snapshot.resolution,
      imageParam: { shortside: snapshot.shortside, numLayers: snapshot.numLayers },
      prompt,
      childNodeIds: [placeholder.id],
    }
    if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > MAX_TASK_INPUT_BYTES) {
      this.setUi({ busy: false, message: '图像分层参数过长，请缩短提示词后重试' })
      return
    }

    this.locked = true
    this.cover = undefined
    this.setUi({ busy: true })
    const run: LayerDelivery = {
      runId: uuid(),
      canvasId: this.scope.canvasId,
      nodeId: this.scope.nodeId,
      placeholderId: placeholder.id,
      previousTaskId: layerData(this.tool).taskInfo?.taskId,
      input: snapshot,
      phase: 'preparing',
      outputIds: {},
    }
    const output: ImageLayerOutput = { runId: run.runId, slot: 0, state: 'loading' }
    placeholder.data = { ...placeholder.data, params: { ...layerData(placeholder).params, layerOutput: output } }
    const edge = this.makeEdge(placeholder.id)
    const named = this.nameNodes([placeholder], [edge])[0]
    let submitted = false
    let initialSaveConfirmed = false
    try {
      const changes = () => ({ addNodes: [named], addEdges: [edge], updateNodes: [this.deliveryUpdate(run)] })
      await this.save(changes, true)
      initialSaveConfirmed = true
      this.assertRun(run)
      if (!this.scope.canRun(snapshot.sourceImage)) throw new CollaborationError('LAYER_DELIVERY_FAILED', '输入图片或权限已变化，请重新确认后运行')
      const checking: LayerDelivery = { ...run, phase: 'checking' }
      // 区分准备与发出请求。组件恢复时只核对原运行，避免删除其它页仍在提交的占位。
      await this.save(() => ({ updateNodes: [this.deliveryUpdate(checking)] }))
      this.assertRun(checking)
      if (!this.scope.canRun(snapshot.sourceImage)) throw new CollaborationError('LAYER_DELIVERY_FAILED', '输入图片或权限已变化，请重新确认后运行')
      submitted = true
      const response: Envelope<{ taskId?: string; versionNumber?: CanvasVersionNumber }> = await this.api.create({
        type: 'IMAGE_LAYERING',
        canvasId: this.scope.canvasId,
        nodeId: this.scope.nodeId,
        data: payload,
      })
      if (!this.isCurrent() || this.delivery?.runId !== run.runId) return
      this.syncVersion(response.data?.versionNumber)
      if (response.code === 'SUCCESS' && response.data?.taskId) {
        await this.accept(checking, response.data.taskId)
        return response.data.taskId
      }
      throw Object.assign(new CollaborationError('LAYER_SUBMISSION_UNKNOWN', response.msg || '未收到图像分层任务号'), { raw: { code: response.code } })
    } catch (error) {
      if (!this.isCurrent()) return
      const failure = error as { code?: unknown; raw?: { code?: unknown }; requestPhase?: string } | undefined
      if (!initialSaveConfirmed) {
        this.locked = false
        if (failure?.requestPhase === 'sent_unknown') {
          this.initialUnknown = run
          await this.recoverAcceptance(run)
        } else {
          this.setUi({ busy: false, message: asErrorMessage(error, '分层准备失败，请重试') })
        }
        return
      }
      if (this.delivery?.runId !== run.runId) return
      const code = String(failure?.raw?.code ?? failure?.code ?? '')
      if (!submitted || failure?.requestPhase === 'not_sent' || PRE_DISPATCH_REJECTIONS.has(code)) {
        const message = code === '5008' ? `当前账号未获模型 ${snapshot.modelId} 的授权，请联系管理员开通` : asErrorMessage(error, '图像分层任务未提交，可重试')
        await this.rejectBeforeDispatch(run, message)
      } else {
        this.locked = false
        await this.recoverAcceptance(run)
      }
    }
  }

  /** 从持久化的建单/交付标记或旧版运行中的 taskInfo 恢复同一任务。无待处理记录时直接返回。 */
  async resume(): Promise<void> {
    if (!this.isCurrent() || this.locked) return
    const run = this.initialUnknown ?? this.delivery
    if (run?.phase === 'complete' || run?.phase === 'failed') {
      this.setUi({ busy: false, message: run.message })
    } else if (run?.taskId) {
      this.beginPolling(run.taskId)
    } else if (run) {
      await this.recoverAcceptance(run)
    } else {
      const task = layerData(this.tool).taskInfo
      if (task?.taskId && task.status === 'running') this.beginPolling(task.taskId)
    }
  }

  /** 撤销该组件的等待和网络读取。已经受理的服务器任务由持久标记继续恢复。 */
  dispose() {
    this.abort.abort()
    clearTimeout(this.timer)
  }

  private assertRun(run: LayerDelivery) {
    this.assertWritable()
    if (this.delivery?.runId !== run.runId) throw new CollaborationError('LAYER_DELIVERY_FAILED', '原图像分层运行已结束')
  }

  private async accept(run: LayerDelivery, taskId: string) {
    this.apply({ updateNodes: [this.deliveryUpdate({ ...run, taskId, phase: 'running' })] })
    this.setLocalTaskStatus('running', taskId, [this.scope.nodeId, run.placeholderId])
    void this.binding!.points.getState().actions.updateUserPoint()
    this.beginPolling(taskId)
    try {
      await this.save(() => ({ updateNodes: [this.deliveryUpdate({ ...run, taskId, phase: 'running' })] }))
    } catch {
      // 受理时后端已绑定 taskInfo，重新进入可按原占位恢复。
    }
  }

  /**
   * 处理明确未派发的运行。占位已连接其他节点时保留节点与连线，并切换到失败状态。
   * @param run 本次运行和首个占位的绑定。
   * @param message 展示给操作者的失败原因。
   * @returns 占位清理和状态处理结束时完成。保存未确认时保留刷新核对提示。
   */
  private async rejectBeforeDispatch(run: LayerDelivery, message: string) {
    const failed: LayerDelivery = { ...run, phase: 'failed', message }
    const changes = (): GraphChanges => {
      const { nodes, edges } = this.state()
      const placeholder = nodes.find(node => node.id === run.placeholderId)
      if (placeholder && edges.some(edge => edge.source === run.placeholderId
        || (edge.target === run.placeholderId && edge.source !== this.scope.nodeId))) {
        return {
          updateNodes: [this.deliveryUpdate(failed), this.outputUpdate(placeholder, { runId: run.runId, slot: 0, state: 'failed', message })],
        }
      }
      return { updateNodes: [this.deliveryUpdate(failed)], deleteNodeIds: placeholder ? [placeholder.id] : undefined }
    }
    let display = message
    try {
      await this.save(changes)
    } catch {
      if (this.isCurrent() && this.delivery?.runId === run.runId) this.apply(changes())
      display = `${message}。占位清理尚未确认，请刷新后核对画布。`
    } finally {
      this.locked = false
      this.setUi({ busy: false, message: display })
    }
  }

  /**
   * 在创建回执不明确时回读原画布和已有任务。只匹配本次占位绑定，避免重发建单。
   * @param run 待核对的运行，包含本次占位以及上一笔任务标识。
   * @returns 核对结束时完成。找到已受理任务后进入轮询，否则保留人工查询入口。
   */
  private async recoverAcceptance(run: LayerDelivery) {
    if (this.locked || !this.isCurrent()) return
    this.locked = true
    this.setUi({ busy: true, message: '正在核对原任务是否已受理' })
    try {
      const remote = await this.readCanvas()
      const remoteTool = remote.nodes.find(node => node.id === this.scope.nodeId)
      if (!remoteTool) throw new CollaborationError('LAYER_DELIVERY_FAILED', '原工具节点已不存在')
      const remoteDelivery = layerData(remoteTool).params?.layerDelivery
      const initialSaveWasUnknown = this.initialUnknown?.runId === run.runId
      if (remoteDelivery?.runId !== run.runId) throw new CollaborationError('LAYER_DELIVERY_FAILED', '画布已更新，请刷新后核对分层任务')
      if (this.initialUnknown?.runId === run.runId) {
        const remotePlaceholder = remote.nodes.find(node => node.id === run.placeholderId)
        const remoteEdge = remote.edges.find(edge => edge.source === this.scope.nodeId && edge.target === run.placeholderId)
        if (!remotePlaceholder || !remoteEdge) throw new CollaborationError('LAYER_DELIVERY_FAILED', '分层占位结果尚未确认，请刷新后核对')
        this.apply({ addNodes: [remotePlaceholder], addEdges: [remoteEdge] })
        this.initialUnknown = undefined
      }
      const { taskInfo, value, product } = layerData(remoteTool)
      const adopted = this.deliveryUpdate(remoteDelivery)
      this.apply({ updateNodes: [{ ...adopted, data: { ...adopted.data, taskInfo, value, product } }] })
      if (initialSaveWasUnknown && remoteDelivery.phase === 'preparing' && !remoteDelivery.taskId) {
        await this.rejectBeforeDispatch(remoteDelivery, '分层准备已恢复，请重新生成')
        return
      }
      if (remoteDelivery.phase === 'complete' || remoteDelivery.phase === 'failed') {
        this.locked = false
        this.setUi({ busy: false, message: remoteDelivery.message })
        return
      }
      if (remoteDelivery.taskId) {
        this.beginPolling(remoteDelivery.taskId)
        return
      }
      const formalId = layerData(remoteTool).taskInfo?.taskId
      const formalPlaceholderId = layerData(remote.nodes.find(node => node.id === run.placeholderId)).taskInfo?.taskId
      let taskId = formalId && formalId === formalPlaceholderId && formalId !== run.previousTaskId ? formalId : undefined
      if (!taskId) {
        for (let page = 1; page <= MAX_RECOVERY_PAGES; page += 1) {
          this.assertRun(run)
          const response: Envelope<ImageLayeringTaskListPage> = await this.api.list(this.scope.canvasId, page, RECOVERY_PAGE_SIZE)
          if (response.code !== 'SUCCESS' || !Array.isArray(response.data?.records)) break
          const matching = response.data.records.filter(
            row => row.type === 'IMAGE_LAYERING' && row.nodeId === this.scope.nodeId && row.inputParam?.childNodeIds?.[0] === run.placeholderId,
          )
          if (matching.length > 1) break
          const row = matching[0]
          if (row && ['RUNNING', 'SUCCESS', 'FAILURE'].includes(row.status?.toUpperCase() || '')) taskId = row.taskId
          if (taskId || response.data.total <= page * RECOVERY_PAGE_SIZE) break
        }
        // 列表查询会顺带收敛运行任务，写入受理标记前更新本画布版本。
        if (taskId) await this.readCanvas()
      }
      this.assertRun(run)
      if (taskId) {
        await this.accept(remoteDelivery, taskId)
        return
      }
    } catch (error) {
      if (!this.isCurrent()) return
      this.setUi({ busy: false, canRetry: true, message: asErrorMessage(error, '原任务受理状态待核对') })
      this.locked = false
      return
    }
    this.locked = false
    this.setUi({ busy: false, canRetry: true, message: '原任务受理状态待核对，请查询原任务' })
  }

  private beginPolling(taskId: string) {
    this.locked = true
    this.currentTaskId = taskId
    this.setUi({ busy: true })
    this.schedulePoll(taskId)
  }

  private schedulePoll(taskId: string) {
    clearTimeout(this.timer)
    if (this.isTaskCurrent(taskId)) {
      this.timer = setTimeout(() => {
        this.timer = undefined
        void this.poll(taskId)
      }, POLL_INTERVAL)
    }
  }

  /**
   * 单次查询源任务，根据回执决定继续轮询、标记失败或交付。回包前后都检查任务归属。
   * @param taskId 当前运行绑定的服务端任务 ID。
   * @returns 本次查询及其状态处理结束时完成。查询或交付异常时显示同任务重查入口。
   */
  private async poll(taskId: string) {
    if (!this.isTaskCurrent(taskId)) return
    try {
      const response: Envelope<ImageLayeringTaskResult> | undefined = await this.api.query(taskId)
      if (!this.isTaskCurrent(taskId)) return
      if (this.binding!.barrier.isUncertain()) await this.readCanvas()
      if (!this.isTaskCurrent(taskId)) return
      const receipt = response?.data
      if (response?.code !== 'SUCCESS' || !receipt || (receipt.taskId && receipt.taskId !== taskId)) throw new CollaborationError('LAYER_DELIVERY_FAILED', '无法获取原分层任务结果')
      switch (receipt.status.toUpperCase()) {
        case 'INIT':
        case 'RUNNING':
          this.schedulePoll(taskId)
          return
        case 'FAILURE':
          await this.finishFailure(taskId, receipt.message || receipt.errInfo || '图像分层失败，请重试')
          return
        case 'SUCCESS':
          if (this.delivery) await this.deliver(taskId, receipt)
          else this.applyLegacyResult(taskId, receipt.result?.childNodeInfo || {})
          return
        default:
          throw new CollaborationError('LAYER_DELIVERY_FAILED', '分层任务返回未知状态，请查询原任务')
      }
    } catch (error) {
      this.setUi({ busy: false, canRetry: true, message: asErrorMessage(error, '分层结果暂时无法交付，请查询原任务') })
    } finally {
      if (!this.timer || !this.isTaskCurrent(taskId)) this.locked = false
    }
  }

  private async finishFailure(taskId: string, message: string) {
    clearTimeout(this.timer)
    this.timer = undefined
    const run = this.delivery
    this.setLocalTaskStatus('failure', taskId, [this.scope.nodeId, ...(run ? [run.placeholderId] : this.legacyChildren(taskId))], message)
    if (run) {
      await this.save(() => {
        const placeholder = this.state().nodes.find(node => node.id === run.placeholderId)
        return {
          updateNodes: [
            this.deliveryUpdate({ ...run, phase: 'failed', message }),
            ...(placeholder ? [this.outputUpdate(placeholder, { runId: run.runId, taskId, slot: 0, state: 'failed', message })] : []),
          ],
        }
      })
    }
    this.setUi({ busy: false, message })
    void this.binding!.points.getState().actions.updateUserPoint()
  }

  /**
   * @param result 当前分层任务的成功回包。兼容把 PSD 混进图片数组的旧代理。
   * @returns 保序的图层、唯一可用的 PSD 原件说明及无法交付 PSD 时的原因。
   */
  private normalizeResult(result: ImageLayeringTaskResult['result']): { images: string[]; psd?: ImageLayeringTaskPsd; psdIssue: string } {
    const urls = Array.isArray(result?.imageList) ? result.imageList : []
    const isOriginalAddress = (value: unknown): value is string => {
      if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false
      try {
        const url = new URL(value)
        return Boolean(url.hostname && !url.username && !url.password)
      } catch {
        return false
      }
    }
    if (urls.some(url => !isOriginalAddress(url))) throw new CollaborationError('LAYER_DELIVERY_FAILED', '分层回包含无效图层地址，请查询原任务')
    const reported = result?.psd
    const provided = isOriginalAddress(reported?.fileUrl) ? reported : undefined
    const legacy: string[] = []
    const images = urls.filter((fileUrl) => {
      if (fileUrl === provided?.fileUrl) return false
      if (!isImageLayerPsdAsset({ fileUrl })) return true
      if (isOriginalAddress(fileUrl)) legacy.push(fileUrl)
      return false
    })
    const candidates = [...new Set(legacy)]
    const psd = provided ?? (candidates.length === 1 ? { fileUrl: candidates[0] } : undefined)
    const psdIssue = candidates.length > 1 ? '图层已生成，返回了多个 PSD 原件，请查询原任务' : reported ? 'PSD 文件地址无效' : PSD_UNAVAILABLE
    return { images, psd, psdIssue }
  }

  /**
   * 在队首核对原占位、任务和连线。已交付且被用户删除的槽位继续由持久记录保护。
   * @param run 当前分层运行。
   * @param taskId 回执对应的任务 ID。
   * @param firstImage 有 PNG 结果时传入首张地址，用于核对服务端已绑定的节点。
   * @returns 校验通过时无返回值，占位与本次交付不匹配时抛错。
   */
  private assertPlaceholder(run: LayerDelivery, taskId: string, firstImage?: string) {
    const { nodes, edges } = this.state()
    const placeholder = nodes.find(node => node.id === run.placeholderId)
    if (!placeholder && this.delivery?.outputIds[0]) return
    const { params, value, taskInfo } = layerData(placeholder)
    const marker = params?.layerOutput
    if (
      placeholder?.type !== 'image' ||
      marker?.runId !== run.runId ||
      marker.slot !== 0 ||
      (marker.taskId && marker.taskId !== taskId) ||
      (taskInfo?.taskId && taskInfo.taskId !== taskId) ||
      (value && value !== firstImage) ||
      !edges.some(edge => edge.source === this.scope.nodeId && edge.target === run.placeholderId)
    ) {
      throw new CollaborationError('LAYER_DELIVERY_FAILED', PLACEHOLDER_MISMATCH)
    }
  }

  /**
   * 先写入可用的 PNG 产物和资产，再尝试 PSD 封面与资产登记。PSD 失败时保留已交付的 PNG。
   * @param taskId 当前已绑定的分层任务。
   * @param receipt 成功终态的任务回执，含分层图片和可选 PSD。
   * @returns 本次交付处理结束时完成。绑定冲突交给调用方显示原任务重查。
   */
  private async deliver(taskId: string, receipt: ImageLayeringTaskResult) {
    clearTimeout(this.timer)
    this.timer = undefined
    const { images: reportedImages, psd: original, psdIssue } = this.normalizeResult(receipt.result)
    const run = this.delivery!
    if (run.outputIds.psd && original && (run.psd?.taskId !== taskId || run.psd.fileUrl !== original.fileUrl)) {
      throw new CollaborationError('LAYER_DELIVERY_FAILED', 'PSD 原件地址与已保存的产物不匹配，现有产物已保留')
    }
    // 已交付 PSD 的清单只能来自本次写入前已确认的顺序，重试回执可能重排图层。
    const deliveredImages = readDeliveredLayerUrls(layerData(this.tool), run, taskId)
    if (run.outputIds.psd && !deliveredImages) throw new CollaborationError('LAYER_DELIVERY_FAILED', PSD_MANIFEST_MISMATCH)
    const images = reportedImages.length ? (deliveredImages ?? reportedImages) : reportedImages
    const linkedUrl = receipt.result?.childNodeInfo?.[run.placeholderId]
    if (linkedUrl && linkedUrl !== images[0]) throw new CollaborationError('LAYER_DELIVERY_FAILED', PLACEHOLDER_MISMATCH)

    if (!images.length) {
      if (Object.keys(run.outputIds).length) throw new CollaborationError('LAYER_DELIVERY_FAILED', '已保存的图片槽与分层结果不匹配，现有产物已保留')
      const message = `${EMPTY_RESULT}，请查询原任务`
      await this.save(() => {
        this.assertRun(run)
        this.assertPlaceholder(run, taskId)
        const placeholder = this.state().nodes.find(node => node.id === run.placeholderId)
        return {
          updateNodes: [
            this.deliveryUpdate({ ...run, phase: 'partial', message }),
            ...(placeholder ? [this.outputUpdate(placeholder, { runId: run.runId, taskId, slot: 0, state: 'failed', message })] : []),
          ],
        }
      })
      this.setLocalTaskStatus('success', taskId, [this.scope.nodeId, run.placeholderId])
      this.setUi({ busy: false, canRetry: true, message })
      return
    }

    await this.persistOutputs(run, taskId, images, original?.fileUrl)
    this.assertRun(run)
    const confirmedImages = run.outputIds.psd ? images : (readDeliveredLayerUrls(layerData(this.tool), this.delivery!, taskId) ?? images)
    this.setLocalTaskStatus('success', taskId, [this.scope.nodeId, run.placeholderId])
    let pngAssetError: unknown
    let existingPsdWritePending = false
    try {
      await this.registerAssets(run, confirmedImages)
    } catch (error) {
      pngAssetError = error
    }
    try {
      this.assertRun(run)
      if (!original) {
        if (pngAssetError) throw pngAssetError
        await this.setDeliveryPhase(run, 'partial', psdIssue)
        this.setUi({ busy: false, canRetry: true, message: psdIssue })
        return
      }
      const knownPsd = parseImageLayerPsd(this.delivery?.psd)
      if (run.outputIds.psd && (knownPsd?.taskId !== taskId || knownPsd.fileUrl !== original.fileUrl)) throw new CollaborationError('LAYER_DELIVERY_FAILED', PSD_MANIFEST_MISMATCH)
      const cached = [knownPsd, this.cover].find(item => item?.taskId === taskId && item.fileUrl === original.fileUrl)
      const psd = cached ?? (await this.ensurePsdCover(taskId, original, confirmedImages))
      this.cover = psd
      existingPsdWritePending = Boolean(run.outputIds.psd)
      await this.persistOutputs(run, taskId, confirmedImages, psd.fileUrl, psd)
      existingPsdWritePending = false
      // 保存失败但回读确认时也使用画布已确认的快照，节点与资产的图层清单应保持一致。
      const savedPsd = parseImageLayerPsd(this.delivery?.psd)
      if (savedPsd?.taskId !== taskId || savedPsd.fileUrl !== psd.fileUrl) throw new CollaborationError('LAYER_DELIVERY_FAILED', '未确认 PSD 画布产物，请查询原任务')
      await this.registerAssets(run, [], savedPsd)
      if (pngAssetError) throw pngAssetError
      await this.setDeliveryPhase(run, 'complete')
      this.setUi({ busy: false })
    } catch (error) {
      if (!this.isTaskCurrent(taskId)) return
      const message = asErrorMessage(error, '图层已生成，PSD 或资产待交付')
      // PNG 交付已保存待确认状态，补写回执不明时避免用本地旧清单覆盖远端。
      if (!existingPsdWritePending) await this.setDeliveryPhase(run, 'partial', message)
      this.setUi({ busy: false, canRetry: true, message })
    }
  }

  /**
   * 将产物槽位保存到画布。首槽复用占位 ID，其余槽位用任务和序号生成稳定 ID。
   * @param run 当前分层运行及占位。
   * @param taskId 后端任务 ID。
   * @param images 保序的 PNG 图层。
   * @param psdFileUrl PSD 原件地址，用于识别旧记录里混在图片槽位的文件。
   * @param psd 已有可用封面时用于保存 PSD 节点的元数据。
   * @returns 保存得到确认或回读验证后完成。用户删除过的已交付槽位仍保留记录。
   */
  private async persistOutputs(run: LayerDelivery, taskId: string, images: string[], psdFileUrl?: string, psd?: ImageLayerPsdMetadata) {
    this.assertRun(run)
    const planned = this.scope.prepareNodes(images.length + (psd ? 1 : 0))
    const rows = [
      ...images.map((url, slot) => ({ slot: slot as number | 'psd', url, node: planned[slot], psd: undefined as ImageLayerPsdMetadata | undefined })),
      ...(psd ? [{ slot: 'psd' as const, url: psd.coverUrl ?? psd.fileUrl, node: planned[images.length], psd }] : []),
    ]
    let intended: LayerDelivery | undefined
    let attemptedNewIds = new Set<string>()
    let manifestRepair: {
      binding: Parameters<typeof readBoundPsdNode>[1]
      layers: ImageLayerPsdPreviewLayer[]
      updateChild: boolean
    } | undefined
    const changes = (): GraphChanges => {
      this.assertRun(run)
      this.assertPlaceholder(run, taskId, images[0])
      const { nodes } = this.state()
      const existing = new Map(nodes.map(node => [node.id, node]))
      const latest = this.delivery!
      const savedPsd = latest.psd
      if (psd && latest.outputIds.psd && (savedPsd?.taskId !== taskId || savedPsd.fileUrl !== psd.fileUrl)) {
        throw new CollaborationError('LAYER_DELIVERY_FAILED', 'PSD 原件地址与已保存的产物不匹配，现有产物已保留')
      }
      if (latest.outputIds.psd) {
        const savedOrder = readDeliveredLayerUrls(layerData(this.tool), latest, taskId)
        if (savedOrder?.length !== images.length || !savedOrder.every((url, slot) => url === images[slot])) throw new CollaborationError('LAYER_DELIVERY_FAILED', PSD_MANIFEST_MISMATCH)
      }
      const outputIds = { ...latest.outputIds }
      const savedImageMismatch = Object.entries(outputIds).some(([slot, id]) => {
        if (slot === 'psd') return false
        const value = layerData(existing.get(id)).value
        return Number(slot) >= images.length || Boolean(value && (value === psdFileUrl || isImageLayerPsdAsset({ fileUrl: value })))
      })
      if (savedImageMismatch) throw new CollaborationError('LAYER_DELIVERY_FAILED', '已保存的图片槽与分层结果不匹配，现有产物已保留')
      const addNodes: Node[] = []
      const addEdges: Edge[] = []
      const updateNodes: NonNullable<GraphChanges['updateNodes']> = []
      for (const row of rows) {
        const id = row.slot === 0 ? run.placeholderId : outputIdentity(taskId, row.slot)
        if (outputIds[row.slot]) continue
        const candidate = existing.get(id)
        if (!candidate && row.slot !== 0 && !row.node) throw new CollaborationError('LAYER_DELIVERY_FAILED', '画布图片节点尚未就绪，请查询原任务')
        outputIds[row.slot] = id
        const marker: ImageLayerOutput = { runId: run.runId, taskId, slot: row.slot, state: 'ready' }
        if (candidate) {
          updateNodes.push(this.outputUpdate(candidate, marker, row.url, row.psd))
        } else if (row.slot !== 0) {
          let newNode = { ...row.node, id }
          if (row.psd) {
            const base = (layerData(this.tool).title?.trim() || '图像分层').replace(/\.psd$/i, '')
            const occupiedTitles = new Set(nodes.map(node => layerData(node).title?.trim()))
            let title = `${base}.psd`
            for (let index = 2; occupiedTitles.has(title); index++) title = `${base}-${index}.psd`
            newNode = preserveNodeTitle({ ...newNode, data: { ...newNode.data, title } })
          }
          const update = this.outputUpdate(newNode, marker, row.url, row.psd)
          addNodes.push({ ...newNode, data: { ...newNode.data, ...update.data } })
          addEdges.push(this.makeEdge(id))
        }
      }
      // 其他页面若已在队列中交付同一 PSD，继续保留其已确认的快照。
      let nextPsd = latest.outputIds.psd ? savedPsd : psd || savedPsd
      const psdNodeId = run.outputIds.psd
      const existingPsdNode = psdNodeId && psdNodeId === latest.outputIds.psd ? existing.get(psdNodeId) : undefined
      if (psd && savedPsd && existingPsdNode) {
        const binding = { nodeId: psdNodeId, runId: run.runId, taskId, fileUrl: psd.fileUrl }
        const childPsd = readBoundPsdNode(existingPsdNode, binding)
        const parentLayers = parseImageLayerPsd(savedPsd)?.previewLayers
        const childLayers = childPsd?.previewLayers
        if (!childPsd || (parentLayers && childLayers && !samePreviewLayers(childLayers, parentLayers))) throw new CollaborationError('LAYER_DELIVERY_FAILED', PSD_MANIFEST_MISMATCH)
        if (!parentLayers || !childLayers) {
          const inferredLayers = parseImageLayerPsd({ ...savedPsd,
            previewLayers: images.map((url, slot) => ({ slot, url })) })?.previewLayers
          const layers = parentLayers ?? childLayers ?? (inferredLayers?.length === images.length ? inferredLayers : undefined)
          if (!layers) throw new CollaborationError('LAYER_DELIVERY_FAILED', PSD_MANIFEST_MISMATCH)
          manifestRepair = { binding, layers, updateChild: !childLayers }
          if (!parentLayers) nextPsd = { ...savedPsd, previewLayers: layers }
          if (!childLayers) updateNodes.push(this.outputManifestUpdate(existingPsdNode, layers))
        }
      }
      intended = { ...latest, phase: 'partial', outputIds, psd: nextPsd }
      attemptedNewIds = new Set(addNodes.map(node => node.id))
      updateNodes.push(this.deliveryUpdate(intended, latest.outputIds.psd ? undefined : images))
      return { addNodes: this.nameNodes(addNodes, addEdges), addEdges, updateNodes }
    }
    try {
      await this.save(changes)
    } catch (error) {
      if (!this.isTaskCurrent(taskId) || !intended) throw error
      const remote = await this.readCanvas()
      if (!this.isTaskCurrent(taskId) || this.delivery?.runId !== run.runId) throw error
      const savedTool = layerData(remote.nodes.find(node => node.id === this.scope.nodeId))
      const saved = savedTool.params?.layerDelivery
      if (saved?.runId !== run.runId || Object.entries(intended.outputIds).some(([slot, id]) => saved.outputIds?.[slot] !== id)) throw error
      let repairedChild: NonNullable<GraphChanges['updateNodes']>[number] | undefined
      if (manifestRepair) {
        const { binding, layers, updateChild } = manifestRepair
        const remotePsd = parseImageLayerPsd(saved.psd)
        const remoteNode = remote.nodes.find(node => node.id === binding.nodeId)
        if (
          saved.canvasId !== this.scope.canvasId ||
          saved.nodeId !== this.scope.nodeId ||
          saved.taskId !== taskId ||
          (saved.phase !== 'partial' && saved.phase !== 'complete') ||
          remotePsd?.taskId !== taskId ||
          remotePsd.fileUrl !== binding.fileUrl ||
          !samePreviewLayers(remotePsd.previewLayers, layers) ||
          !samePreviewLayers(readBoundPsdNode(remoteNode, binding)?.previewLayers, layers)
        ) {
          throw error
        }
        const currentNode = this.state().nodes.find(node => node.id === binding.nodeId)
        const currentPsd = readBoundPsdNode(currentNode, binding)
        if (currentNode && (!currentPsd || (currentPsd.previewLayers && !samePreviewLayers(currentPsd.previewLayers, layers)))) throw error
        if (updateChild && currentNode && currentPsd
          && !currentPsd.previewLayers) repairedChild = this.outputManifestUpdate(currentNode, layers)
      }
      const savedImages = readDeliveredLayerUrls(savedTool, saved, taskId) ?? images
      const savedNewNodes = remote.nodes.filter(node => attemptedNewIds.has(node.id))
      const savedNewIds = new Set(savedNewNodes.map(node => node.id))
      const savedPlaceholder = run.outputIds.psd ? undefined : remote.nodes.find(node => node.id === run.placeholderId)
      this.apply({
        addNodes: savedNewNodes,
        addEdges: remote.edges.filter(edge => edge.source === this.scope.nodeId && savedNewIds.has(edge.target)),
        updateNodes: [
          this.deliveryUpdate(saved, run.outputIds.psd ? undefined : savedImages),
          ...(savedPlaceholder ? [this.outputUpdate(savedPlaceholder, { runId: run.runId, taskId, slot: 0, state: 'ready' }, savedImages[0])] : []),
          ...(repairedChild ? [repairedChild] : []),
        ],
      })
    }
  }

  private async setDeliveryPhase(run: LayerDelivery, phase: LayerDelivery['phase'], message?: string) {
    await this.save(() => {
      this.assertRun(run)
      return { updateNodes: [this.deliveryUpdate({ ...this.delivery!, phase, message })] }
    })
  }

  /**
   * @param taskId 已绑定到本画布和工具的任务 ID。
   * @param psd 原件说明。存在持久封面时直接消费，否则仅解码原件内嵌合成图并存储 PNG。
   * @param images 已确认的图层槽位，用于构建和封面同批次保存的 PSD 预览清单。
   * @returns 持久 PSD 原件、封面、预览清单及已知属性。
   */
  private async ensurePsdCover(taskId: string, psd: ImageLayeringTaskPsd, images: string[]): Promise<ImageLayerPsdMetadata> {
    const metadata = { ...psd, version: 1, taskId, previewLayers: images.map((url, slot) => ({ slot, url })) }
    const provided = parseImageLayerPsd(metadata)
    if (provided) return provided
    throw new CollaborationError('LAYER_DELIVERY_FAILED', 'PSD 文件信息无效，请查询原任务')
  }

  /**
   * 按原件地址、画布和产物节点查重，并复用通用素材接口登记缺项。
   * @param run 当前运行，用于各次请求前核对作用域。
   * @param images PNG 地址，顺序与已交付图片槽一致。
   * @param psd 可选的 PSD 原件元数据。封面和图层清单存入来源信息。
   * @returns 登记确认后完成，查重或登记失败时拒绝。成功新增后通知资产列表刷新。
   */
  private async registerAssets(run: LayerDelivery, images: string[], psd?: ImageLayerPsdMetadata) {
    const outputIds = this.delivery?.outputIds
    const scopeId = this.scope.canvasId
    const numericId = Number(scopeId)
    if (!Number.isSafeInteger(numericId) || numericId <= 0) throw new CollaborationError('LAYER_DELIVERY_FAILED', '画布编号无法用于素材登记，请查询原任务')
    const canvasId = numericId
    const sourceParam = { toolNodeName: '图像分层', toolNodeKey: 'imageLayoutTool' }
    const files = [
      ...images.map((url, slot) => ({ url, nodeId: outputIds?.[slot], psd: undefined as ImageLayerPsdMetadata | undefined })),
      ...(psd ? [{ url: psd.fileUrl, nodeId: outputIds?.psd, psd }] : []),
    ]
    const limit = createConcurrencyLimiter(3)
    const lookups = await Promise.all(
      files.map(file =>
        limit(async (): Promise<AddAssetListItem | undefined> => {
          this.assertRun(run)
          if (!file.nodeId) return
          const response: Envelope<{ id?: number; fileUrl?: string } | null> =
            await this.api.asset({ canvasId: scopeId, fileUrl: file.url, nodeId: file.nodeId })
          if (response.code !== 'SUCCESS') throw new CollaborationError('LAYER_DELIVERY_FAILED', '无法核对分层资产，请查询原任务')
          if (response.data?.id && response.data.fileUrl === file.url) return
          return {
            assetType: 1,
            canvasId,
            nodeId: file.nodeId,
            fileUrl: file.url,
            source: 1,
            sourceType: 'workflow',
            fileFormat: file.psd ? 'psd' : 'png',
            sourceParam: JSON.stringify({ ...sourceParam, ...(file.psd ? { __psd: file.psd } : {}) }),
          }
        }),
      ),
    )
    const missing = lookups.filter((file): file is AddAssetListItem => Boolean(file))
    this.assertRun(run)
    if (!missing.length) return
    const response: Envelope<unknown> = await this.api.addAssets(missing)
    if (response.code !== 'SUCCESS') throw new CollaborationError('LAYER_DELIVERY_FAILED', '分层资产登记失败，请查询原任务')
    if (this.isCurrent()) window.dispatchEvent(new Event(IMAGE_LAYER_ASSETS_UPDATED))
  }

  private legacyChildren(taskId: string) {
    const { nodes, edges } = this.state()
    const targets = new Set(edges.filter(edge => edge.source === this.scope.nodeId).map(edge => edge.target))
    return nodes.filter(node => targets.has(node.id) && layerData(node).taskInfo?.taskId === taskId).map(node => node.id)
  }

  private applyLegacyResult(taskId: string, children: Record<string, string>) {
    clearTimeout(this.timer)
    this.timer = undefined
    const state = this.state()
    for (const node of state.nodes) {
      const url = children[node.id]
      if (url) state.actions.updateNodeData(node.id, { ...buildMediaToolOutputNodeData(node.data,
        url), product: [{ value: url }] }, false, false)
    }
    this.setLocalTaskStatus('success', taskId, [this.scope.nodeId, ...Object.keys(children)])
    this.setUi({ busy: false })
  }

  private setLocalTaskStatus(status: string, taskId: string, ids: string[], errorMsg?: string) {
    this.apply({
      updateNodes: this.state()
        .nodes.filter(node => ids.includes(node.id))
        .map(node => ({
          id: node.id,
          data: { taskInfo: { ...layerData(node).taskInfo, taskId, status, errorMsg } },
        })),
    })
  }

  private async readCanvas(): Promise<Graph> {
    const response: Envelope<{ data: string; versionNumber?: CanvasVersionNumber }> = await this.api.canvas(this.scope.canvasId)
    if (!this.isCurrent() || response.code !== 'SUCCESS' || !response.data?.data) throw new CollaborationError('LAYER_DELIVERY_FAILED', '无法核对原画布，请刷新后重试')
    const graph = JSON.parse(response.data.data) as Graph
    const version = response.data.versionNumber
    const validVersion = typeof version === 'string' ? !!version.trim() && version.length <= 100
      : typeof version === 'number' && Number.isSafeInteger(version) && version >= 0
    if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges) || !validVersion) throw new CollaborationError('LAYER_DELIVERY_FAILED', '原画布数据不完整')
    this.syncVersion(version)
    this.binding!.barrier.consumeUncertain()
    return graph
  }

  private deliveryUpdate(run: LayerDelivery, images?: string[]) {
    return {
      id: this.scope.nodeId,
      data: {
        params: { ...layerData(this.tool).params, layerDelivery: run },
        ...(images?.length ? { value: images[0], product: images.map(value => ({ value })) } : {}),
      },
    }
  }

  private outputUpdate(node: Node, output: ImageLayerOutput, url?: string, psd?: ImageLayerPsdMetadata) {
    const data: Record<string, unknown> = url
      ? { ...buildMediaToolOutputNodeData(node.data, url), product: [{ value: url }], taskInfo: { ...layerData(node).taskInfo, status: 'success' } }
      : {}
    return { id: node.id, data: { ...data, params: { ...layerData(node).params, layerOutput: output, ...(psd ? { __psd: psd } : {}) } } }
  }

  private outputManifestUpdate(node: Node, previewLayers: ImageLayerPsdPreviewLayer[]) {
    const params = layerData(node).params
    const savedPsd = params?.__psd ?? (node.data.psd as ImageLayerPsdMetadata | undefined)
    return { id: node.id, data: { params: { ...params, __psd: { ...savedPsd, previewLayers } } } }
  }

  private makeEdge(target: string): Edge {
    return util.dealEdge(util.createDragEdge({ id: 'image_source', nodeId: this.scope.nodeId, type: 'source' } as Parameters<typeof util.createDragEdge>[0], target))
  }

  private nameNodes(nodesToAdd: Node[], edgesToAdd: Edge[]) {
    const { nodes: existingNodes, edges: existingEdges } = this.state()
    return assignNodeTitles({ existingNodes, existingEdges, nodesToAdd, edgesToAdd, mode: 'auto' })
  }

  private edgesAfter(edges: Edge[], changes: GraphChanges) {
    const removed = new Set(changes.deleteNodeIds)
    const edgeIds = new Set(edges.map(edge => edge.id))
    return [...edges.filter(edge => !removed.has(edge.source) && !removed.has(edge.target)),
      ...(changes.addEdges || []).filter(edge => !edgeIds.has(edge.id))]
  }

  /**
   * 通过现有版本队列写入画布局部更新，到队首时才读取节点与边。
   * @param build 生成本次图变更，可能被队列延迟执行。
   * @returns 请求确认且当前实例仍有效时将变更应用到本地。写入失效或失败时拒绝。
   */
  private async save(build: () => GraphChanges, clearSelection = false) {
    let changes: GraphChanges | undefined
    const runId = this.delivery?.runId
    await this.state().actions.partialUpdate(
      this.scope.canvasId,
      (): ParamsContent => {
        this.assertWritable()
        if (this.delivery?.runId !== runId) throw new CollaborationError('LAYER_DELIVERY_FAILED', '原图像分层运行已结束')
        changes = build()
        const { edges } = this.state()
        return {
          addNodes: changes.addNodes,
          updateNodes: changes.updateNodes,
          deleteNodeIds: changes.deleteNodeIds,
          ...(changes.addEdges?.length || changes.deleteNodeIds?.length ? { allEdges: this.edgesAfter(edges, changes) } : {}),
        }
      }, undefined, this.scope.actorUserId, this.scope.environment, async () => {
        const actor = await readDesktopIdentity()
        if (!this.isCurrent() || actor.userId !== this.scope.actorUserId || actor.environment !== this.scope.environment)
          throw new CollaborationError('CONTEXT_GONE', '账号或画布已变化，请重新读取')
        if (this.delivery?.runId === runId && changes) this.apply(changes, { clearSelection })
        else throw new CollaborationError('VERSION_CONFLICT', '分层运行已变化，请重新读取')
      },
    )
  }

  /** 仅主动执行的首次占位挂载清理节点选择；保存确认、任务恢复和补交付保留用户后来的选择。 */
  private apply(changes: GraphChanges, { clearSelection = false }: { clearSelection?: boolean } = {}) {
    const state = this.state()
    const removed = new Set(changes.deleteNodeIds)
    const existing = new Set(state.nodes.map(node => node.id))
    const updates = new Map(changes.updateNodes?.map(item => [item.id, item.data]))
    const nodes = state.nodes
      .filter(node => !removed.has(node.id))
      .map((node) => {
        const current = clearSelection ? { ...node, selected: false } : node
        const update = updates.get(node.id)
        if (!update) return current
        const params = update.params as LayerNodeData['params']
        return {
          ...current,
          data: { ...node.data, ...update, ...(params ? { params: { ...layerData(node).params,
            ...params, layerPrompt: layerData(node).params?.layerPrompt } } : {}) },
        }
      })
    this.binding!.store.setState({
      nodes: [...nodes, ...(changes.addNodes || []).filter(node => !existing.has(
        node.id)).map(node => (clearSelection ? { ...node, selected: false } : node))],
      edges: this.edgesAfter(state.edges, changes),
      ...(clearSelection ? { isSelection: false } : {}),
    })
  }
}
