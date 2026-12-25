import { NodeToolbar, Position, useUpdateNodeInternals, type Edge, type Node } from '@xyflow/react'
import { useState, useMemo, memo, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { isEqual } from 'lodash-es'
import { toast } from 'sonner'
import setting from '../../../settings/setting'
import { syncCanvasVersionNumber, useFlowStore } from '@/store/flowStore'
import hooks from '../../../hooks'
import toolUtil from '../../../utils/toolUtil'
import type { Handler } from '../../../utils/type'
import styles from '../index.module.less'
import { request } from '../../../../../../../src/request'
import { runCanvasVersionPolling } from '@/lib/canvasVersionBarrier'
import { getCanvasViewBinding } from '../../../../../../../src/canvas-service-binding'
import { isDesktopProcessOwned } from '../../../../../../../src/process-ownership'
import { isNodeEditProtected } from '../../../../../../../src/canvas-node-protection'
import { parseChildNodeInfoFromPollData } from '../../../../../../../src/tool-output-info'
import { usePointStore } from '@/store/pointStore'
import NodeOperation from '../../../components/nodeControl/NodeOperation'
import NodeTitle from '../../../components/nodeControl/NodeTitle'
import StatusOverlay from '../../../components/nodeControl/StatusOverlay'
import ToolContent from '../../../components/nodeControl/ToolContent'
import LimitHandler from '../../../customHandler/LimitHandler'
import ToolModal from '../../../components/promptControl/ToolModal'
import GifContent from '../../../components/nodeControl/GifContent'
import util from '../../../utils/util'
import { isToolUsable } from '../../../utils/modelPermission'
import VideoProcessPromptModel from './VideoProcessPromptModel'
import {
  DEFAULT_MODE,
  HAPPY_WAN_OUTPUT,
  VIDEO_PROCESS_ASPECT_RATIO,
  getDefaultNodeParams,
  getHappyWanParamsError,
  getModelConfig,
  getVideoProcessDuration,
  isHappyWanModel,
  resolveVideoProcessModelId,
  resolveVideoProcessResolution,
  type VideoProcessMode,
} from './videoProcessModels'

async function readDesktopIdentity() {
  const response = await fetch('/desktop-canvas/api/legacy/identity', { credentials: 'same-origin', signal: AbortSignal.timeout(15000) })
  if (!response.ok) throw new Error('桌面账号不可用')
  const value: unknown = await response.json()
  if (!value || typeof value !== 'object' || !('userId' in value) || typeof value.userId !== 'string' ||
    !('environment' in value) || !['test', 'production'].includes(String(value.environment))) throw new Error('桌面账号信息无效')
  return { userId: value.userId, environment: String(value.environment) }
}

const nodeType = 'videoProcessTool'
const { handlersMap } = setting
const { useNodeOperations, useNodeResizeObserver, useToolPermissionDisabled, useToolOutputChildNodes, useTopNodeToolbarVisible } = hooks
const { getAllSourceNodeIds, defaultWidth, defaultHeight } = toolUtil
const { getSourceMap } = util
const handlers = handlersMap[nodeType]

export function readVideoSource(nodes: Node[], edges: Edge[], id: string) {
  const { videos, mediaByTypeCounts, mediaInputs } = getSourceMap(nodes, edges, id)
  const value = videos[0]?.value
  return {
    videoUrl: typeof value === 'string' ? value.trim() : '',
    single: mediaByTypeCounts.videos === 1 && videos.length === 1,
    mediaInputs,
  }
}

function validReferences(urls: unknown, limit: number) {
  return urls == null || (Array.isArray(urls) && urls.length <= limit && urls.every(url => typeof url === 'string' && url.trim()))
}

// 报价和建单共用同一份白名单。历史节点可能保留其他模型的参数，先检查原值，再做默认值处理。
export function buildVideoProcessTaskData(
  canvasId: string,
  nodeId: string,
  source: ReturnType<typeof readVideoSource>,
  p: Record<string, unknown>,
  userId?: number | string,
) {
  const { videoUrl } = source
  const algorithmTaskType = (p.algorithmTaskType as VideoProcessMode) || DEFAULT_MODE
  const modelId = resolveVideoProcessModelId(algorithmTaskType, p.modelId)
  const happyWan = isHappyWanModel(modelId)
  const editing = algorithmTaskType === 'async_video_editing_create'
  let error = getHappyWanParamsError(p)
  if (!videoUrl) error = '请连接视频节点'
  else if (happyWan && !source.single) error = '请只连接一个有效的原视频'
  else if (happyWan && editing && (!validReferences(p.imageUrlList, 50) || !validReferences(p.audioUrlList, 10))) error = '请检查视频编辑的参考图和参考音频'
  if (error) return { error, task: null, costKey: '' }

  const resolution = resolveVideoProcessResolution(modelId, p.resolution)
  const duration = getVideoProcessDuration(algorithmTaskType, modelId, p.duration)
  const videoParams: Record<string, unknown> = {
    aspect_ratio: VIDEO_PROCESS_ASPECT_RATIO,
    duration,
  }
  if (resolution) videoParams.resolution = resolution
  if (happyWan) {
    // 格式和水印已从面板移除，报价与建单统一忽略旧节点保存的这两项设置。
    videoParams.output_format = HAPPY_WAN_OUTPUT.outputFormat
    videoParams.watermark = HAPPY_WAN_OUTPUT.watermark
    videoParams.enable_audio = true
  }

  const taskData: Record<string, unknown> = {
    algorithmTaskType,
    modelId,
    videoUrlList: [videoUrl],
    prompt: String(p.prompt ?? '').trim(),
    videoParams,
  }
  if (!happyWan || editing) {
    if (Array.isArray(p.imageUrlList) && p.imageUrlList.length) taskData.imageUrlList = p.imageUrlList
    if (Array.isArray(p.audioUrlList) && p.audioUrlList.length) taskData.audioUrlList = p.audioUrlList
  }

  return {
    task: { type: 'VIDEO_PROCESS', canvasId, nodeId, data: taskData },
    costKey: JSON.stringify([userId, canvasId, nodeId, algorithmTaskType, modelId, resolution, duration, videoUrl]),
  }
}

const VideoProcessTool = (props: any) => {
  const toolPermissionDisabled = useToolPermissionDisabled(nodeType)
  const updateNodeInternals = useUpdateNodeInternals()
  const { updateUserPoint, setNeedPoint } = usePointStore(state => state.actions)
  const { data, id, selected, width, height, positionAbsoluteX, positionAbsoluteY } = props
  const position = { x: positionAbsoluteX, y: positionAbsoluteY }
  const { value, taskInfo, title, titleStyle } = data
  const { status, errorMsg, taskId } = taskInfo || {}
  const intervalRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dataRef = useRef(data)
  const paramsSaveRef = useRef<{ canvasId: string; request: Promise<unknown> | null } | null>(null)
  const submitting = useRef(false)
  const nodeRef = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState(false)
  const [tempTaskId, setTempTaskId] = useState('')
  const [execute, setExecute] = useState(false)
  const [gifShow, setGifShow] = useState(false)

  const isSelection = useFlowStore(state => state.isSelection)
  const edges = useFlowStore(state => state.edges)
  const nodes = useFlowStore(state => state.nodes)
  const canvasId = useFlowStore(state => state.canvasId)
  const [identity, setIdentity] = useState<{ userId: string; environment: string }>()
  useEffect(() => {
    let active = true
    void readDesktopIdentity().then((value) => { if (active) setIdentity(value) })
      .catch(() => { if (active) setIdentity(undefined) })
    return () => { active = false }
  }, [canvasId])
  const userId = identity?.userId
  const { updateNodeData, updateNodeStatus } = useFlowStore(state => state.actions)
  const {
    prepareChildNodes,
    attachChildNodes,
    markChildNodesFailure,
    applyChildNodeInfo,
    applyChildNodeInfoFromPollData,
    childNodeIdsRef,
  } = useToolOutputChildNodes({
    toolNodeId: id,
    nodeWidth: width,
    childType: 'video',
    sourceHandleId: 'video_source',
  })

  const { handleCopy, handleDelete, handleEdit, handleChangeTitleStyle, handleAddPrevNode } = useNodeOperations(id, data)
  const topToolbarVisible = useTopNodeToolbarVisible(!focus && !isSelection && selected)
  useNodeResizeObserver(nodeRef as React.RefObject<HTMLElement>, id, updateNodeInternals)

  const actualWidth = useMemo(() => width || defaultWidth, [width])
  const actualHeight = useMemo(() => height || defaultHeight, [height])
  const sourceNodeIds = useMemo(() => getAllSourceNodeIds(edges, id), [edges, id])

  const source = useMemo(() => readVideoSource(nodes, edges, id), [nodes, edges, id])
  const { videoUrl, mediaInputs } = source

  const promptModalVisible = useMemo(() => !isSelection && selected, [isSelection, selected])
  const actualTaskId = useMemo(() => tempTaskId || taskId, [taskId, tempTaskId])

  useEffect(() => {
    dataRef.current = data
  }, [data])

  const {
    task,
    costKey,
    error: inputError,
  } = useMemo(
    () => (selected ? buildVideoProcessTaskData(canvasId, id, source, data.params ?? getDefaultNodeParams(), userId) : { task: null, costKey: '', error: undefined }),
    [selected, canvasId, id, source, data.params, userId],
  )
  const quoteKey = task && identity ? JSON.stringify([identity.environment, userId, task]) : ''
  const pendingKey = userId && canvasId ? `dsh:personal-video-process:${JSON.stringify([identity?.environment, userId, canvasId, id])}` : ''
  const [unknownTask, setUnknownTask] = useState(false)
  useEffect(() => {
    try {
      const pending = pendingKey ? localStorage.getItem(pendingKey) : null
      setTempTaskId('')
      childNodeIdsRef.current = []
      setUnknownTask(pending !== null)
      if (pending && pending !== 'pending') {
        const record: unknown = JSON.parse(pending)
        if (record && typeof record === 'object' && 'taskId' in record && typeof record.taskId === 'string') {
          setTempTaskId(record.taskId)
          if ('childNodeIds' in record && Array.isArray(record.childNodeIds) && record.childNodeIds.every(item => typeof item === 'string'))
            childNodeIdsRef.current = record.childNodeIds
        }
      }
    } catch { setUnknownTask(true) }
  }, [pendingKey])
  const [quote, setQuote] = useState<{ key: string; points: number }>()
  const [pointLoading, setPointLoading] = useState(false)
  useEffect(() => {
    if (!selected || !task || !identity || !quoteKey) return
    let active = true
    setPointLoading(true)
    setQuote(undefined)
    void request<number>('order-server/api/cost/externalTask', task, { headers: { 'x-canvas-actor': identity.userId, 'x-canvas-environment': identity.environment } }).then((result) => {
      if (!active) return
      const points = result.data
      if (result.code === 'SUCCESS' && typeof points === 'number' && Number.isSafeInteger(points) && points >= 0)
        setQuote({ key: quoteKey, points })
    }).catch(() => { if (active) setQuote(undefined) }).finally(() => { if (active) setPointLoading(false) })
    return () => { active = false }
  }, [selected, quoteKey])
  const caculatePoint = quote?.key === quoteKey ? quote.points : 0
  const happyWan = isHappyWanModel(task?.data.modelId)

  useEffect(() => {
    if (!selected) setGifShow(false)
  }, [selected])

  useEffect(() => {
    if (!userId || isDesktopProcessOwned(id) || (status !== 'running' && !unknownTask) || !actualTaskId) return

    const poll = async () => {
      try {
        const actor = await readDesktopIdentity()
        if (!identity || actor.userId !== identity.userId || actor.environment !== identity.environment) return
        const { code, data: resData }: any = await runCanvasVersionPolling(
          () => request('game-ai-editor-center/api/v2/workflow/external-task/result', { taskId: actualTaskId }, { headers: { 'x-canvas-actor': String(userId), 'x-canvas-environment': identity?.environment ?? '' } }),
          (response: any) => {
            const version = response?.data?.versionNumber
            syncCanvasVersionNumber(canvasId, version)
            return typeof version === 'number' || typeof version === 'string'
          },
        )
        syncCanvasVersionNumber(canvasId, resData?.versionNumber)
        if (!getWritableNode()) return
        if (code !== 'SUCCESS' || !resData) {
          intervalRef.current = setTimeout(poll, 5000)
          return
        }
        if (resData.status === 'RUNNING') {
          intervalRef.current = setTimeout(poll, 3000)
        } else if (resData.status === 'SUCCESS') {
          let result = resData.result
          if (typeof result === 'string') { try { result = JSON.parse(result) } catch { result = undefined } }
          const info = parseChildNodeInfoFromPollData(resData)
          const videoUrls = Array.isArray(result?.videoUrls) ? result.videoUrls : []
          const resultUrl = typeof videoUrls[0] === 'string' ? videoUrls[0] : ''
          if (!resultUrl && !Object.values(info ?? {}).some(value => typeof value === 'string' && value)) {
            setExecute(false)
            toast.error('原任务已结束，但结果尚未确认，请在基线画布核对')
            return
          }
          if (unknownTask && childNodeIdsRef.current.some(childId => !useFlowStore.getState().nodes.some(node => node.id === childId))) {
            setExecute(false)
            toast.error('原任务已结束，但结果节点尚未确认，请在基线画布核对')
            return
          }
          applyChildNodeInfoFromPollData(resData)
          const firstChild = childNodeIdsRef.current[0]
          if (resultUrl && firstChild && !info?.[firstChild]) applyChildNodeInfo({ [firstChild]: resultUrl })
          if (resultUrl) {
            const latestData = dataRef.current
            updateNodeData(id, { ...latestData, value: resultUrl, product: [{ value: resultUrl, type: 'video' }] }, true, false)
          }
          setExecute(false)
          updateNodeStatus(id, 'success')
          if (pendingKey) { localStorage.removeItem(pendingKey); setUnknownTask(false) }
          updateUserPoint()
        } else if (['FAIL', 'FAILED', 'FAILURE', 'CANCELLED'].includes(resData.status)) {
          const errorMessage = resData.message || '生成失败，请重试'
          setExecute(false)
          updateNodeStatus(id, 'failure', errorMessage)
          markChildNodesFailure(errorMessage)
          if (pendingKey) { localStorage.removeItem(pendingKey); setUnknownTask(false) }
          updateUserPoint()
        } else {
          intervalRef.current = setTimeout(poll, 5000)
        }
      } catch {
        // A failed query does not establish the task outcome. Keep the original task for retry.
        intervalRef.current = setTimeout(poll, 5000)
      }
    }

    intervalRef.current = setTimeout(poll, 200)
    return () => {
      if (intervalRef.current) clearTimeout(intervalRef.current)
    }
  }, [
    status,
    unknownTask,
    pendingKey,
    identity,
    userId,
    actualTaskId,
    id,
    canvasId,
    updateNodeData,
    updateNodeStatus,
    updateUserPoint,
    applyChildNodeInfo,
    applyChildNodeInfoFromPollData,
    childNodeIdsRef,
    markChildNodesFailure,
  ])

  useEffect(() => {
    if (status === 'running') setExecute(true)
  }, [canvasId, status])

  const getWritableNode = useCallback(() => {
    const { canvasId: currentCanvasId, nodes, readOnly, versionConflict } = useFlowStore.getState()
    if (
      !identity ||
      !canvasId ||
      currentCanvasId !== canvasId ||
      readOnly ||
      versionConflict ||
      getCanvasViewBinding()?.collaboration ||
      isDesktopProcessOwned(id)
    )
      return
    return nodes.find(node => node.id === id && !isNodeEditProtected(node))
  }, [canvasId, id, identity])

  const saveNodeParams = useCallback(
    (params: Record<string, unknown>) => {
      if (!identity) throw new Error('桌面账号不可用，请重新登录')
      const request = useFlowStore
        .getState()
        .actions.partialUpdate(
          canvasId,
          { updateNodes: [{ id, data: { params } }] },
          undefined,
          identity.userId,
          identity.environment,
        )
      const save = { canvasId, request }
      paramsSaveRef.current = save
      void request.then(
        () => {
          if (paramsSaveRef.current === save) paramsSaveRef.current = null
        },
        () => {
          if (paramsSaveRef.current !== save) return
          paramsSaveRef.current = { canvasId, request: null }
          if (getWritableNode()) toast.error('视频处理参数保存失败，请重试')
        },
      )
      return request
    },
    [canvasId, getWritableNode, id, identity],
  )

  const patchNodeParams = useCallback(
    (patch: Record<string, unknown>, isRecord = true) => {
      const latest = getWritableNode()?.data
      if (!latest) return
      const currentParams = (latest.params ?? {}) as Record<string, unknown>
      if (Object.entries(patch).every(([key, value]) => currentParams[key] === value)) return
      const params = { ...currentParams, ...patch }
      const newData = { ...latest, params }
      dataRef.current = newData
      updateNodeData(id, newData, isRecord, false)
      void saveNodeParams(params)
    },
    [getWritableNode, id, saveNodeParams, updateNodeData],
  )
  const handlePromptChange = useCallback((prompt: string) => patchNodeParams({ prompt }, false), [patchNodeParams])

  const validPrice = !pointLoading && quote?.key === quoteKey
  const disabledReason = unknownTask ? '上次提交结果未确认，请先在基线画布核对原任务' : inputError ?? (!validPrice && !pointLoading ? '未获得有效报价，请确认当前参数' : undefined)
  const allowSend = !!task && status !== 'running' && !toolPermissionDisabled && !execute && !unknownTask && !!pendingKey && validPrice

  // 保存期间切换账号、节点或报价后，即便切回相同金额，也要重新确认。
  const confirmedQuote = useRef<{ key: string; points: number } | null>(null)
  useLayoutEffect(() => {
    if (validPrice && !toolPermissionDisabled && status !== 'running') confirmedQuote.current = { key: costKey, points: caculatePoint }
    return () => {
      confirmedQuote.current = null
    }
  }, [validPrice, toolPermissionDisabled, status, costKey, caculatePoint, quoteKey])

  const submitTask = async () => {
    const writable = getWritableNode()
    if (!writable) return

    const latestParams = (writable.data.params ?? getDefaultNodeParams()) as Record<string, unknown>
    const latest = buildVideoProcessTaskData(canvasId, id, source, latestParams, userId)
    const confirmation = confirmedQuote.current
    const priceChanged =
      JSON.stringify([identity?.environment, userId, latest.task]) !== quoteKey ||
      latest.costKey !== costKey ||
      confirmation?.key !== costKey ||
      confirmation.points !== caculatePoint
    if (!latest.task || latest.task.data.modelId !== task?.data.modelId || priceChanged) {
      toast.error(latest.error ?? '视频处理参数已变化，请确认最新报价后重新提交')
      return
    }
    const prompt = latestParams.prompt
    if (getModelConfig(String(latest.task.data.modelId))?.requiresPrompt && (typeof prompt !== 'string' || !prompt.trim())) return

    setExecute(true)
    try {
      const pendingSave = paramsSaveRef.current
      if (pendingSave?.canvasId === canvasId) await (pendingSave.request ?? saveNodeParams(latestParams))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '视频处理参数保存失败')
      setExecute(false)
      return
    }
    let actor: Awaited<ReturnType<typeof readDesktopIdentity>>
    try { actor = await readDesktopIdentity() }
    catch { setExecute(false); toast.error('桌面账号不可用，请重新登录'); return }
    if (!identity || actor.userId !== identity.userId || actor.environment !== identity.environment) {
      setExecute(false); toast.error('桌面账号已变化，请重新打开画布'); return
    }
    const current = getWritableNode()
    if (!current) {
      setExecute(false)
      return
    }
    {
      const state = useFlowStore.getState()
      const currentSource = readVideoSource(state.nodes, state.edges, id)
      if (
        confirmedQuote.current !== confirmation ||
        !isToolUsable(state.toolNodePermission, nodeType) ||
        (current.data.taskInfo as { status?: string } | undefined)?.status === 'running' ||
        (happyWan && !currentSource.single) ||
        JSON.stringify([
          identity?.environment,
          userId,
          buildVideoProcessTaskData(canvasId, id, currentSource, latestParams, userId).task,
        ]) !== quoteKey ||
        (paramsSaveRef.current?.canvasId === canvasId || !isEqual(current.data.params, latestParams))
      ) {
        setExecute(false)
        toast.error('视频处理输入或报价已变化，请重新确认')
        return
      }
    }

    const childNodes = prepareChildNodes()
    if (!childNodes.length) {
      setExecute(false)
      return
    }
    const childNodeIds = childNodes.map(node => node.id)
    setNeedPoint(caculatePoint)

    const costParams = { ...latest.task, data: { ...latest.task.data, childNodeIds } }

    try {
      if (!pendingKey || localStorage.getItem(pendingKey) !== null) throw new Error('上次提交结果未确认，请先核对原任务')
      localStorage.setItem(pendingKey, 'pending')
    } catch {
      setUnknownTask(true)
      setExecute(false)
      toast.error('无法安全记录提交状态，请先核对原任务')
      return
    }
    try {
      const res: any = await request('game-ai-editor-center/api/v2/workflow/external-task', costParams,
        { receiptMode: 'agent', headers: { 'x-canvas-actor': String(userId), 'x-canvas-environment': identity?.environment ?? '' } })
      syncCanvasVersionNumber(canvasId, res.data?.versionNumber)
      if (res.code === 'SUCCESS' && res.data?.taskId) {
        localStorage.setItem(pendingKey, JSON.stringify({ taskId: res.data.taskId, childNodeIds }))
        if (!res.data?.sharedOutputsPersisted) {
          await attachChildNodes(childNodes)
          if (!childNodeIds.every(childId => useFlowStore.getState().nodes.some(node => node.id === childId)))
            throw new Error('结果节点尚未确认，请核对原任务')
        } else setExecute(false)
        setTempTaskId(res.data.taskId)
        setUnknownTask(true)
        updateNodeStatus(id, 'running')
        updateUserPoint()
      } else {
        setUnknownTask(true)
        setExecute(false)
        toast.error('任务返回结果不完整，请先核对原任务')
      }
    } catch (e: any) {
      setExecute(false)
      if (e.requestPhase === 'not_sent' || e.requestPhase === 'rejected') {
        localStorage.removeItem(pendingKey)
        updateNodeStatus(id, 'failure', e.message || '任务创建失败')
      } else {
        setUnknownTask(true)
        toast.error('任务提交结果未确认，请先核对原任务')
      }
    }
  }

  const handleExecute = async () => {
    if (!allowSend || submitting.current) return
    if (!window.confirm(`确认执行视频处理，预计消耗 ${caculatePoint} 赛点？`)) return
    submitting.current = true
    try {
      await submitTask()
    } finally {
      submitting.current = false
    }
  }

  const previewUrls = useMemo(() => (value ? [value] : []), [value])

  return (
    <div ref={nodeRef} className={`rounded-2xl relative hover:ring-2 ring-white/65 transition-all ${selected && 'ring-2'}`} style={{ width: actualWidth, height: actualHeight }}>
      {handlers.map((item: Handler) => (
        <LimitHandler type={item.type} position={item.position} id={item.id} style={item.style} key={item.id} limit={item.limit} />
      ))}
      <div className={styles.tool}>
        <ToolContent
          onTryConnect={() => handleAddPrevNode(nodeType, position)}
          type={nodeType}
          sourceNodeIds={sourceNodeIds}
          onTipClick={flag => setGifShow(flag)}
        />
      </div>
      <NodeTitle
        name={title}
        nodeType={nodeType}
        selected={selected}
        titleStyle={titleStyle}
        setTitleStyle={handleChangeTitleStyle}
        onEdit={handleEdit}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
      />
      {status === 'failure' && <StatusOverlay status={status} errorMsg={errorMsg} type={nodeType} id={id} />}
      <NodeToolbar isVisible={topToolbarVisible} position={Position.Top} align='center' offset={36}>
        <NodeOperation type={nodeType} url={value} status={status} previewUrls={previewUrls} onCopy={handleCopy} onDelete={handleDelete} />
      </NodeToolbar>
      {promptModalVisible && (
        <NodeToolbar isVisible={promptModalVisible} position={Position.Bottom} align='center'>
          <ToolModal id={id} radius='large'>
            <VideoProcessPromptModel
              status={status}
              isExcute={execute}
              videoUrl={videoUrl}
              mediaInputs={mediaInputs}
              data={data}
              onParamsChange={patchNodeParams}
              onChangePrompt={handlePromptChange}
              onSend={handleExecute}
              caculatePoint={caculatePoint}
              pointLoading={pointLoading}
              allowSend={allowSend}
              disabledReason={disabledReason}
            />
          </ToolModal>
        </NodeToolbar>
      )}
      <NodeToolbar isVisible={gifShow} position={Position.Right} align='center'>
        <GifContent type={nodeType} />
      </NodeToolbar>
    </div>
  )
}

export default memo(VideoProcessTool)
