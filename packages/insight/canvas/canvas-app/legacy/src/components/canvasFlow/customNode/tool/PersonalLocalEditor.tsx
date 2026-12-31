import toolStyles from './index.module.less'
import { memo, useMemo, useState } from 'react'
import { NodeToolbar, Position, type NodeProps } from '@xyflow/react'
import type { MediaRef } from '@insight/video-editor'
import { useFlowStore } from '@/store/flowStore'
import hooks from '../../hooks'
import setting from '../../settings/setting'
import util from '../../utils/util'
import NodeOperation from '../../components/nodeControl/NodeOperation'
import NodeTitle, { type titleStyleData } from '../../components/nodeControl/NodeTitle'
import LimitHandler from '../../customHandler/LimitHandler'
import ToolCornerActionButton from '../../components/nodeControl/ToolCornerActionButton'
import { getCanvasViewBinding } from '../../../../../../src/canvas-service-binding'
import { isNodeEditProtected } from '../../../../../../src/canvas-node-protection'
import { request } from '../../../../../../src/request'
import { VideoEditorControl } from '../../../../../../src/collaboration/videoEditor/VideoEditorControl'
import { loadVideoEditor } from '../../../../../../src/collaboration/videoEditor/load'
import type { VideoEditorSession } from '../../../../../../src/collaboration/videoEditor/session'
import { DirectorDeskControl } from '../../../../../../src/collaboration/directorDesk/DirectorDeskControl'
import { loadDirectorDesk } from '../../../../../../src/collaboration/directorDesk/load'
import { assertDirectorProjectSafe } from '../../../../../../src/collaboration/directorDesk/projectSafety'
import { createVideoEditorSession, createDirectorSession } from '../../../../../../src/collaboration/localEditors'
import { CollaborationError } from '../../../../../../src/collaboration/protocol'
import { createPersonalEditorLease } from '../../../../../../src/collaboration/personalEditorLease'
import type { DirectorDeskProject, DirectorDeskSession } from '../../../../../../src/collaboration/directorDesk/types'

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) =>
  object(item) ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right))) : item)

async function account() {
  const response = await fetch('/desktop-canvas/api/legacy/identity', { credentials: 'same-origin', signal: AbortSignal.timeout(15000) })
  if (!response.ok) throw new Error('桌面账号不可用，请重新登录')
  const value: unknown = await response.json()
  if (!object(value) || typeof value.userId !== 'string' || !['test', 'production'].includes(String(value.environment)))
    throw new Error('桌面账号信息无效，请重新登录')
  return { userId: value.userId, environment: String(value.environment) }
}

async function personalScope(id: string, type: string) {
  const binding = getCanvasViewBinding()
  if (!binding || binding.collaboration) throw new Error('画布状态已变化，请重新打开')
  const canvasId = binding.canvasId
  const actor = await account()
  const assertActive = () => {
    const state = binding.store.getState()
    const node = state.nodes.find(item => item.id === id && item.type === type)
    if (
      getCanvasViewBinding() !== binding ||
      binding.collaboration ||
      state.canvasId !== canvasId ||
      state.readOnly ||
      state.versionConflict ||
      !node || isNodeEditProtected(node)) throw new Error('画布或登录状态已变化，请重新打开编辑器')
    return node
  }
  const checkAccount = async () => {
    assertActive()
    const current = await account()
    assertActive()
    if (current.userId !== actor.userId || current.environment !== actor.environment) throw new Error('登录账号已变化，请重新打开编辑器')
  }
  assertActive()
  return { binding, canvasId, actor, assertActive, checkAccount }
}

// The project service omits null map entries. OpenCut represents both unset sizes explicitly.
function personalTimeline(value: unknown) {
  if (!object(value) || !object(value.document)) return value
  const scene = value.document.opencutSerialized
  if (!object(scene) || !object(scene.settings)) return value
  const settings = { originalCanvasSize: null, lastCustomCanvasSize: null, ...scene.settings }
  return { ...value, document: { ...value.document, opencutSerialized: { ...scene, settings } } }
}

export async function personalVideoSession(id: string, initialMedia: MediaRef[]): Promise<VideoEditorSession> {
  const scope = await personalScope(id, 'videoEditorTool')
  let uncertain = false
  let videoBase: string | undefined
  const saveKey = `dsh:personal-video-save:${JSON.stringify([scope.actor.environment, scope.actor.userId, scope.canvasId, id])}`
  const content = (value: unknown) => {
    const timeline = personalTimeline(value)
    return object(timeline) ? canonical({ document: timeline.document, mediaRefs: timeline.mediaRefs }) : undefined
  }
  const read = async () => {
    await scope.checkAccount()
    const response = await request<unknown>('game-ai-editor-center/api/editor-project/get', { canvasId: scope.canvasId, nodeId: id }, { method: 'GET', headers: { 'x-canvas-actor': scope.actor.userId, 'x-canvas-environment': scope.actor.environment } })
    await scope.checkAccount()
    if (!('data' in response) && !('body' in response)) throw new Error('剪辑工程响应无效，请重新打开')
    const result = personalTimeline(response.data ?? response.body ?? null)
    if (result !== null && (!object(result) || String(result.canvasId) !== scope.canvasId || result.nodeId !== id ||
      !object(result.document) || !Array.isArray(result.mediaRefs)))
      throw new CollaborationError('INVALID_PROTOCOL', '剪辑工程响应无效，请重新打开')
    const pending = localStorage.getItem(saveKey)
    if (pending !== null) {
      const marker: unknown = JSON.parse(pending)
      if (!object(marker) || typeof marker.after !== 'string' || marker.after !== content(result))
        throw new Error('上次剪辑工程保存结果未确认，请重新读取画布核对')
      localStorage.removeItem(saveKey)
    }
    videoBase = content(result)
    return result
  }
  const session = {
    canvasId: scope.canvasId,
    nodeId: id,
    actorUserId: scope.actor.userId,
    environment: scope.actor.environment,
    isOwner: true,
    initialMedia,
    assertActive: () => { scope.assertActive() }, recordActivity: () => { scope.assertActive() },
    subscribe: (listener: () => void) => scope.binding.store.subscribe(listener),
    getProject: read,
    async saveProject(input: Parameters<VideoEditorSession['saveProject']>[0]) {
      if (uncertain) {
        const saved = await read()
        uncertain = false
        if (content(saved) === content(input)) return saved
      }
      await scope.checkAccount()
      try {
        localStorage.setItem(saveKey, JSON.stringify({ before: videoBase, after: content(input) }))
        const response = await request<unknown>('game-ai-editor-center/api/editor-project', { ...input, canvasId: scope.canvasId, nodeId: id }, { method: 'PUT', receiptMode: 'agent', headers: { 'x-canvas-actor': scope.actor.userId, 'x-canvas-environment': scope.actor.environment } })
        await scope.checkAccount()
        let result = personalTimeline(response.data ?? response.body)
        if (!object(result) || !object(result.document) || !Array.isArray(result.mediaRefs)) {
          const confirmed = await request<unknown>('game-ai-editor-center/api/editor-project/get', { canvasId: scope.canvasId, nodeId: id },
            { method: 'GET', headers: { 'x-canvas-actor': scope.actor.userId, 'x-canvas-environment': scope.actor.environment } })
          await scope.checkAccount()
          result = personalTimeline(confirmed.data ?? confirmed.body)
        }
        if (!object(result) || String(result.canvasId) !== scope.canvasId || result.nodeId !== id ||
          !object(result.document) || !Array.isArray(result.mediaRefs) || content(result) !== content(input))
          throw new CollaborationError('EDITOR_PROJECT_UNAVAILABLE', '剪辑工程保存结果无效，请重新打开核对')
        localStorage.removeItem(saveKey)
        videoBase = content(result)
        return result
      } catch (error) {
        if (object(error) && (error.requestPhase === 'not_sent' || error.requestPhase === 'rejected')) localStorage.removeItem(saveKey)
        else uncertain = true
        throw error
      }
    },
  }
  const exported = createVideoEditorSession(createPersonalEditorLease(scope, id, {
    read, write: (document, mediaRefs) => session.saveProject({ document: document as Parameters<VideoEditorSession['saveProject']>[0]['document'], mediaRefs: mediaRefs as MediaRef[] }),
  }))
  return { ...exported, ...session }
}

export async function personalDirectorSession(id: string): Promise<DirectorDeskSession> {
  const scope = await personalScope(id, 'directorDeskTool')
  const node = scope.assertActive()
  const params = object(node.data.params) ? node.data.params : {}
  const prior = params.directorProject
  if (prior != null) assertDirectorProjectSafe(prior)
  let base = canonical(prior)
  const saveKey = `dsh:personal-director-save:${JSON.stringify([scope.actor.environment, scope.actor.userId, scope.canvasId, id])}`
  const pending = localStorage.getItem(saveKey)
  if (pending !== null) {
    const record: unknown = JSON.parse(pending)
    if (!object(record) || typeof record.after !== 'string' || record.after !== base)
      throw new Error('上次导演台保存结果未确认，请重新读取画布核对')
    localStorage.removeItem(saveKey)
  }
  let uncertain = false
  const session = {
    canvasId: scope.canvasId, nodeId: id, initialProject: prior == null ? undefined : structuredClone(prior),
    assertActive: () => { scope.assertActive() }, recordActivity: () => { scope.assertActive() },
    async saveProject(project: DirectorDeskProject) {
      if (uncertain) throw new Error('导演台工程保存结果未确认，请重新打开核对')
      assertDirectorProjectSafe(project)
      await scope.checkAccount()
      const current = scope.assertActive()
      const currentParams = object(current.data.params) ? current.data.params : {}
      if (canonical(currentParams.directorProject) !== base) throw new CollaborationError('VERSION_CONFLICT', '导演台工程已变化，请重新打开核对')
      try {
        localStorage.setItem(saveKey, JSON.stringify({ before: base, after: canonical(project) }))
        await scope.binding.store
          .getState()
          .actions.partialUpdate(
            scope.canvasId,
            () => {
              const queued = scope.assertActive()
              const queuedParams = object(queued.data.params) ? queued.data.params : {}
              if (canonical(queuedParams.directorProject) !== base) throw new CollaborationError('VERSION_CONFLICT', '导演台工程已变化，请重新打开核对')
              return { updateNodes: [{ id, data: { params: { ...queuedParams, directorProject: project } } }] }
            },
            undefined,
            scope.actor.userId,
            scope.actor.environment,
            async () => {
              await scope.checkAccount()
              const latest = scope.assertActive()
              const latestParams = object(latest.data.params) ? latest.data.params : {}
              if (canonical(latestParams.directorProject) !== base) throw new CollaborationError('VERSION_CONFLICT', '导演台工程已变化，请重新打开核对')
              scope.binding.store
                .getState()
                .actions.updateNodeData(
                  id,
                  { ...latest.data, params: { ...latestParams, directorProject: project } },
                  true,
                  false,
                )
              base = canonical(project)
              localStorage.removeItem(saveKey)
            },
          )
      } catch (error) {
        if (object(error) && (error.requestPhase === 'not_sent' || error.requestPhase === 'rejected')) localStorage.removeItem(saveKey)
        else uncertain = true
        throw error
      }
    },
  }
  const exported = createDirectorSession(createPersonalEditorLease(scope, id, { read: async () => null, write: async () => null }))
  return { ...exported, ...session, async export(result, project) {
    await exported.export(result, project)
    base = canonical(project)
  } }
}

/** Personal editor nodes use the original editor with account-scoped project persistence. */
function PersonalLocalEditor(props: NodeProps) {
  const { id, data, selected, width, height } = props
  const type = props.type ?? ''
  const nodes = useFlowStore(state => state.nodes)
  const edges = useFlowStore(state => state.edges)
  const readOnly = useFlowStore(state => state.readOnly)
  const isSelection = useFlowStore(state => state.isSelection)
  const [focus, setFocus] = useState(false)
  const { handleCopy, handleDelete, handleEdit, handleChangeTitleStyle } = hooks.useNodeOperations(id, data)
  const visible = hooks.useTopNodeToolbarVisible(!focus && !isSelection && selected)
  const locked = hooks.useToolPermissionDisabled(type)
  const initialMedia = useMemo((): MediaRef[] => {
    const { images, videos, audios } = util.getSourceMap(nodes, edges, id)
    return ([['image', images], ['video', videos], ['audio', audios]] as const).flatMap(([mediaType, items]) =>
      items.flatMap((item, index) => item.value ? [{ id: `canvas_${mediaType}_${item.edgeId || index}`, url: item.value,
        mediaType, name: item.title || `${mediaType} ${index + 1}`, source: 'canvas_input' as const }] : []))
  }, [nodes, edges, id])
  const trigger = (start: () => void, busy: boolean) => <ToolCornerActionButton toolType={type} active={!busy && !locked && !readOnly}
    label={busy ? '正在打开…' : '点击进入编辑器'} onClick={(event) => { event.stopPropagation(); start() }} />
  const value = typeof data.value === 'string' ? data.value : ''
  const background = !value ? toolStyles.tool : 'bg-[#262626]'
  return <div className={`relative rounded-2xl hover:ring-2 ring-white/65 ${selected ? 'ring-2' : ''}`} style={{ width: width || 400, height: height || 400 }}>
    {(setting.handlersMap[type as keyof typeof setting.handlersMap] ?? []).map(port => <LimitHandler key={port.id} {...port} />)}
    <div className={`relative flex h-full w-full items-center justify-center rounded-2xl border border-white/20 ${background}`}>
      {value && (type === 'videoEditorTool' || (object(data.params) && data.params.lastExportMediaType === 'video') ? <video className='h-full w-full rounded-2xl object-cover' src={value} muted playsInline /> : <img className='h-full w-full rounded-2xl object-contain' src={value} alt='' />)}
      <div className='absolute bottom-3 right-3'>
        {type === 'videoEditorTool' ? <VideoEditorControl trigger={trigger} disabled={locked || readOnly} load={loadVideoEditor} open={() => personalVideoSession(id, initialMedia)} />
          : <DirectorDeskControl
            trigger={trigger}
            disabled={locked || readOnly}
            load={loadDirectorDesk}
            open={() => personalDirectorSession(id)}
          />}
      </div>
    </div>
    <NodeTitle name={typeof data.title === 'string' ? data.title : ''} nodeId={id} nodeType={type} selected={selected} titleStyle={object(data.titleStyle) ? data.titleStyle as titleStyleData : undefined}
      onEdit={handleEdit} setTitleStyle={handleChangeTitleStyle} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} />
    <NodeToolbar nodeId={id} isVisible={visible} position={Position.Top} offset={36}>
      <NodeOperation nodeId={id} type={type} url={value} status={object(data.taskInfo) && typeof data.taskInfo.status === 'string' ? data.taskInfo.status : undefined} onCopy={handleCopy} onDelete={handleDelete} />
    </NodeToolbar>
  </div>
}

export default memo(PersonalLocalEditor)
