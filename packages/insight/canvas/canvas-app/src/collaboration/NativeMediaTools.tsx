import toolStyles from '@/components/canvasFlow/customNode/tool/index.module.less'
import { useEffect, useMemo, useRef, useState } from 'react'
import { NodeToolbar, Position, type Node } from '@xyflow/react'
import { toast } from 'sonner'
import { useFlowStore } from '@/store/flowStore'
import util, { type MediaInputItem } from '@/components/canvasFlow/utils/util'
import ToolCornerActionButton from '@/components/canvasFlow/components/nodeControl/ToolCornerActionButton'
import SendButton from '@/components/canvasFlow/components/promptControl/SendButton'
import { NativeToolRunControl } from './NativeToolRunControl'
import ToolContent from '@/components/canvasFlow/components/nodeControl/ToolContent'
import CanvasAssetPreview from '@/components/canvasFlow/components/CanvasAssetPreview'
import AudioPlayer from '@/components/common/fileControl/AudioPlayer'
import VideoPlayer from '@/components/common/fileControl/VideoPlayer'
import { AudioClipBar, getAudioDuration, clipAudioFromUrl } from '@/components/canvasFlow/components/toolControl/AudioClip'
import ImageLipSyncPromptModel from '@/components/canvasFlow/customNode/tool/imageLipSync/ImageLipSyncPromptModel'
import PoseTransferPromptModel from '@/components/canvasFlow/customNode/tool/poseTransfer/PoseTransferPromptModel'
import type { CharacterInfo } from '@/components/canvasFlow/customNode/tool/imageLipSync/types'
import { VideoProcessControl } from './videoProcess/VideoProcessControl'
import { VideoEditorControl } from './videoEditor/VideoEditorControl'
import { loadVideoEditor } from './videoEditor/load'
import { DirectorDeskControl } from './directorDesk/DirectorDeskControl'
import { loadDirectorDesk } from './directorDesk/load'
import { collaborationMessage } from './error-message'
import { LocalExportRecoveryNotice } from './LocalExportRecoveryNotice'
import type { JsonObject } from './protocol'
import type { CollaborationView } from './view'

const mediaTypes = new Set(['audioClipTool', 'imageLipSyncTool', 'poseTransVideoTool', 'videoProcessTool', 'videoEditorTool', 'directorDeskTool'])

/** Check whether a tool has native media inputs, a timeline, or a dedicated editor.
 * @param type - Canvas node type.
 * @returns Whether this module renders the node.
 */
export function isNativeMediaTool(type?: string): boolean { return !!type && mediaTypes.has(type) }

function savedCharacters(value: unknown, imageUrl: string): CharacterInfo | undefined {
  if (!value || typeof value !== 'object' || !imageUrl) return undefined
  const info = value as Record<string, unknown>
  if (info.status !== 'success' || info.imageUrl !== imageUrl || !Array.isArray(info.bboxInfo) || !Array.isArray(info.maskUrls) ||
      !info.maskUrls.every(item => typeof item === 'string') || info.maskUrls.length !== info.bboxInfo.length ||
      !info.bboxInfo.every(box => Array.isArray(box) && box.length === 4 && box.every(n => typeof n === 'number' && Number.isFinite(n)))) return undefined
  return { status: 'success', imageUrl, maskUrls: info.maskUrls, bboxInfo: info.bboxInfo }
}

/** Native media controls backed by the current shared node and its editing lease.
 * @param props - Node, editing state, shared view and tool actions.
 * @returns The native tool body and its editing controls.
 */
export function NativeMediaTools({ node, editable, change, view, onTryConnect }: {
  node: Node
  editable: boolean
  change(patch: JsonObject): void
  view: CollaborationView
  onTryConnect(): void
}) {
  const nodes = useFlowStore(state => state.nodes)
  const edges = useFlowStore(state => state.edges)
  const canvasId = useFlowStore(state => state.canvasId)
  const sources = useMemo(() => util.getSourceMap(nodes, edges, node.id), [nodes, edges, node.id])
  const sourceIds = useMemo(() => edges.filter(edge => edge.target === node.id).map(edge => edge.source), [edges, node.id])
  const imageUrl = sources.images[0]?.value || ''
  const videoUrl = sources.videos[0]?.value || ''
  const audioUrl = sources.audios[0]?.value || ''
  const value = typeof node.data.value === 'string' ? node.data.value : ''
  const task = node.data.taskInfo && typeof node.data.taskInfo === 'object' && 'status' in node.data.taskInfo ? String(node.data.taskInfo.status) : ''
  const running = task === 'running'
  const params = node.data.params && typeof node.data.params === 'object' && !Array.isArray(node.data.params) ? node.data.params as Record<string, unknown> : {}
  const type = node.type || ''
  const canChange = editable && !running
  const [audioBusy, setAudioBusy] = useState(false)
  const [preview, setPreview] = useState(false)
  const [exportRecovery, setExportRecovery] = useState<Awaited<ReturnType<NonNullable<CollaborationView['editors']>['imageExport']>>>()
  const audioInFlight = useRef(false)
  const update = (patch: Record<string, unknown>) => {
    const state = view.getState()
    if (!canChange || state.selectedId !== node.id || !state.locked || !state.connected) return
    change(JSON.parse(JSON.stringify(patch)) as JsonObject)
  }
  const reorder = (order: MediaInputItem[]) => {
    if (!canChange || !view.graph) return
    try {
      const edit = view.graph.edit(node.id)
      void edit.save({ type: 'reorderInputs', id: node.id, edgeIds: order.map(item => item.edgeId) }).catch(error => toast.error(collaborationMessage(error)))
    } catch (error) { toast.error(collaborationMessage(error)) }
  }
  const editors = view.editors
  const renderSend = (allowed: boolean, flush?: () => void) => editors && <NativeToolRunControl
    disabled={!canChange || !allowed || view.getState().canExecute === false}
    open={async () => {
      await view.graph?.flushParameters?.(node.id)
      return editors.nativeTool(node.id)
    }}
    trigger={({ begin, disabled, busy }) => <SendButton isExcute={busy} allowSend={!disabled}
      caculatePoint={0} quoteBeforeSend onClick={() => { flush?.(); begin() }} />} />
  const saveAudio = async (from: number, to: number) => {
    if (audioInFlight.current || !canChange || !editors || !audioUrl) return
    const sameInput = () => {
      const current = useFlowStore.getState()
      return util.getSourceMap(current.nodes, current.edges, node.id).audios[0]?.value === audioUrl
    }
    const active = () => {
      const current = view.getState()
      return current.connected && current.locked && current.selectedId === node.id && sameInput()
    }
    if (!active()) { toast.error('节点或音频输入已变化，请重新选择'); return }
    audioInFlight.current = true
    setAudioBusy(true)
    try {
      update({ audioStartSecond: from, audioEndSecond: to })
      if (!active()) throw new Error('节点或音频输入已变化，请重新选择')
      const session = await editors.imageExport(node.id)
      if (!active() || !session.isCurrent()) throw new Error('节点或音频输入已变化，请重新选择')
      if (session.pending) setExportRecovery(session)
      session.recordActivity()
      const blob = await clipAudioFromUrl(audioUrl, from, to)
      if (!active() || !session.isCurrent()) throw new Error('节点或音频输入已变化，请重新选择')
      session.recordActivity()
      await session.save(new File([blob], `clip-${Date.now()}.wav`, { type: 'audio/wav' }))
    } catch (error) { toast.error(collaborationMessage(error)) }
    finally { audioInFlight.current = false; setAudioBusy(false) }
  }
  const display = value || (type === 'audioClipTool' ? audioUrl : '')
  const specialist = type === 'directorDeskTool' || type === 'videoEditorTool'
  const trigger = (start: () => void, disabled: boolean) => <ToolCornerActionButton toolType={type}
    label={running ? '处理中…' : '点击进入编辑器'} active={!disabled && canChange} stopPropagation
    icon={<div className="iconfont text-3xl icon-import" />} onClick={start} />
  const characterInfo = savedCharacters(node.data.characterInfo, imageUrl)
  const background = specialist && !display ? toolStyles.tool : 'bg-[#1f1f1f]'
  return <>
    {exportRecovery && <LocalExportRecoveryNotice recovery={exportRecovery} onClear={() => setExportRecovery(undefined)} />}
    <div className={`relative h-full min-h-64 w-full overflow-hidden rounded-2xl border border-white/25 ${background}`}>
      {display && type === 'directorDeskTool' && params.lastExportMediaType !== 'video' ? <img src={display} alt="" className="h-full w-full object-contain" />
        : display ? type !== 'audioClipTool' && !(type === 'videoEditorTool' && params.lastExportMediaType === 'audio') ? <VideoPlayer url={display} pauseWhileRunning={running} onPreview={() => setPreview(true)} /> : <AudioPlayer url={display} height={250} />
          : !specialist && <ToolContent type={type} sourceNodeIds={sourceIds} onTryConnect={onTryConnect} />}
      {specialist && editors && <div className={display ? 'absolute bottom-3 right-3 nodrag' : 'absolute inset-0 flex items-center justify-center'}>
        {type === 'videoEditorTool'
          ? <VideoEditorControl trigger={trigger} disabled={!canChange} open={() => editors.videoEditor(node.id)} load={loadVideoEditor} />
          : <DirectorDeskControl
            trigger={trigger}
            disabled={!canChange}
            open={() => editors.directorDesk(node.id)}
            load={loadDirectorDesk}
          />}
      </div>}
    </div>
    {preview && display && <CanvasAssetPreview visible nodeId={node.id} urls={[display]} onClose={() => setPreview(false)} />}
    {node.selected && !specialist && <NodeToolbar isVisible position={Position.Bottom} align='center' offset={44}>
      <div className='nodrag nopan rounded-lg border border-white/10 bg-[#262626] text-white' onPointerDown={event => event.stopPropagation()}>
        {type === 'audioClipTool' && audioUrl && <ClipTimeline kind='audio' url={audioUrl} params={params} editable={canChange && !audioBusy} busy={audioBusy} change={update} onAudioSave={saveAudio} />}
        {type === 'imageLipSyncTool' && <fieldset disabled={!canChange} inert={!canChange}>
          <ImageLipSyncPromptModel collaborative renderSend={renderSend} nodeId={node.id} canvasId={canvasId || ''} data={{ params }} status={task} isExcute={running}
            imageUrl={imageUrl} audioUrl={audioUrl} characterInfo={characterInfo}
            onChangePrompt={prompt => update({ prompt })}
            onParamsChange={update}
            onCharacterInfoChange={() => {}}
            onSend={() => {}}
            caculatePoint={0}
          />
          {params.mode === 'multiple' && Array.isArray(params.selectedCharacterIndexes) && params.selectedCharacterIndexes.length > 0 &&
            <button type='button' className='mx-4 mb-2 rounded bg-white/15 px-3 py-1 text-xs disabled:opacity-50' disabled={!canChange}
              onClick={() => update({ selectedCharacterIndexes: [] })}>清空已选人物</button>}
          {params.mode === 'multiple' && editors && <div className='flex items-center gap-2 px-4 pb-2 text-xs text-white/65'>
            {characterInfo?.status !== 'success' && <span>请先识别图片中的人物</span>}
            <NativeToolRunControl disabled={!canChange || view.getState().canExecute === false}
              label='人物识别' open={() => editors.nativeTool(node.id, { kind: 'characters' })} />
          </div>}
        </fieldset>}
        {type === 'poseTransVideoTool' && <fieldset disabled={!canChange} inert={!canChange}>
          <PoseTransferPromptModel
            collaborative
            renderSend={renderSend}
            status={task}
            isExcute={running}
            imageUrl={imageUrl}
            videoUrl={videoUrl}
            mediaInputs={sources.mediaInputs} data={{ params }} onParamsChange={update} onChangePrompt={prompt => update({ prompt })}
            onMediaOrderChange={reorder} onSend={() => {}} caculatePoint={0} />
        </fieldset>}
        {editors && type === 'videoProcessTool' && <VideoProcessControl nodeId={node.id} params={params} videoUrl={videoUrl} mediaInputs={sources.mediaInputs}
          status={task} disabled={!canChange} canExecute={view.getState().canExecute !== false}
          single={sources.mediaByTypeCounts.videos === 1 && sources.videos.length === 1}
          change={update}
          flush={async () => {
            await view.graph?.flushParameters?.(node.id)
          }}
          open={() => editors.videoProcess(node.id)}
        />}
      </div>
    </NodeToolbar>}
  </>
}

function ClipTimeline({ kind, url, params, editable, busy, change, onAudioSave }: {
  kind: 'audio'
  url: string
  params: Record<string, unknown>
  editable: boolean
  busy?: boolean
  change(patch: JsonObject): void
  onAudioSave?(start: number, end: number): Promise<void>
}) {
  const [duration, setDuration] = useState(0)
  const [reset, setReset] = useState(0)
  useEffect(() => {
    let active = true
    setDuration(0)
    const load = getAudioDuration(url)
    void load.then((value) => { if (active) setDuration(value || 0) }).catch(() => { if (active) setDuration(0) })
    return () => { active = false }
  }, [kind, url])
  const startKey = kind === 'audio' ? 'audioStartSecond' : 'videoStartSecond'
  const endKey = kind === 'audio' ? 'audioEndSecond' : 'videoEndSecond'
  const start = typeof params[startKey] === 'number' ? params[startKey] : 0
  const savedEnd = typeof params[endKey] === 'number' ? params[endKey] : 0
  const end = savedEnd > 0 ? savedEnd : duration
  const props = { maxDuration: duration || 9999, minDuration: 2, startSecond: start, endSecond: end,
    permissionDisabled: !editable, confirmLoading: busy, onCancel: () => setReset(value => value + 1),
    onSave: (from: number, to: number) => {
      if (kind === 'audio') return onAudioSave?.(from, to)
      change({ [startKey]: from, [endKey]: to })
    } }
  return <div className='p-2'>
    <AudioClipBar key={url + reset} audioUrl={url} {...props} />
  </div>
}
