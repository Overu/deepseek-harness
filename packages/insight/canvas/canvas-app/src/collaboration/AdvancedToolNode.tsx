import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { NodeToolbar, Position, type Node } from '@xyflow/react'
import { toast } from 'sonner'
import setting from '@/components/canvasFlow/settings/setting'
import hooks from '@/components/canvasFlow/hooks'
import LimitHandler from '@/components/canvasFlow/customHandler/LimitHandler'
import NodeOperation from '@/components/canvasFlow/components/nodeControl/NodeOperation'
import CanvasAssetPreview from '@/components/canvasFlow/components/CanvasAssetPreview'
import NodeTitle from '@/components/canvasFlow/components/nodeControl/NodeTitle'
import { CollaborativeStoryboardTool } from '@/components/canvasFlow/customNode/tool/storyboard/CollaborativeStoryboardTool'
import { useFlowStore } from '@/store/flowStore'
import { nodeOperationsFor } from '@/store/nodeOperations'
import { getCanvasViewBinding } from '../canvas-service-binding'
import type { LayerPromptEditorHandle } from './imageLayerControls/LayerPromptEditor'
import { CollaborativeImageLayer } from './imageLayer'
import { CollaborativeVideoClip } from './videoClip'
import { NativeImageTools } from './NativeImageTools'
import { isNativeMediaTool, NativeMediaTools } from './NativeMediaTools'
import { NativePictureEditors } from './NativePictureEditors'
import { NativePoseAndRedraw } from './NativePoseAndRedraw'
import { canEditNativePrompt } from './nativePromptPermission'
import { collaborationMessage } from './error-message'
import { readOcr } from './toolOcr'
import type { JsonObject } from './protocol'
import type { CollaborationView } from './view'

type Props = { id?: string; type?: string; selected?: boolean; data?: Record<string, unknown> }
const report = (error: unknown) => toast.error(collaborationMessage(error))
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Render pending inputs locally. The resident graph remains the confirmed server projection. */
export function toolDraft(node: Node, draft: JsonObject): Node {
  const { table, editTexts, ...changes } = draft
  const data = { ...node.data }
  if (table) data.table = table
  if (editTexts) {
    const info = readOcr(data.ocrInfo)
    if (info?.result) data.ocrInfo = { ...info, result: { ...info.result, editTexts } }
  }
  if (Object.keys(changes).length) data.params = { ...(object(data.params) ? data.params : {}), ...changes }
  return { ...node, data }
}

function SharedTool({ view, source }: { view: CollaborationView; source: Node }) {
  const { id, type = '' } = source
  const state = useSyncExternalStore(view.subscribe, view.getState, view.getState)
  const [pending, setPending] = useState<JsonObject>()
  const layerEditor = useRef<LayerPromptEditorHandle>(null)
  const [focus, setFocus] = useState(false)
  const [preview, setPreview] = useState<string>()
  const alone = useFlowStore(s => !s.nodes.some(n => n.id !== id && n.selected))
  const selected = !!source.selected && alone
  const heldByOther = state.occupancy?.get(id)?.owned === false
  const saving = state.nativePending === id
  useEffect(() => { if (!saving) setPending(undefined) }, [saving])
  const node = { ...(saving && pending ? toolDraft(source, pending) : source), selected }
  const data = node.data
  const info = type === 'textRedrawTool' ? data.ocrInfo : type === 'imageLipSyncTool' ? data.characterInfo : undefined
  const recognitionStatus = object(info) ? info.status : undefined
  const status = recognitionStatus === 'running' ? 'running' : object(data.taskInfo) ? String(data.taskInfo.status ?? '') : ''
  const pendingTask = state.pendingTools?.has(id)
  const editable = !pendingTask && selected && status !== 'running' && !!view.graph && canEditNativePrompt(state, id)
  const current = editable && view.graph?.parameterGuard?.(id)
  const ops = nodeOperationsFor(view)
  const { handleCopy, handleDelete, handleEdit, handleChangeTitleStyle } = hooks.useNodeOperations(id, data)
  const change = (patch: JsonObject) => {
    if (!editable || !current || !current()) return
    try {
      ops.change(id, { tool: patch })
      setPending(previous => ({ ...previous, ...patch }))
    } catch (error) { report(error) }
  }
  const connect = async () => {
    if (!editable || !current || !current()) return
    await view.graph?.flushParameters?.(id)
    if (current()) await ops.edit(id).save({ type: 'createInputs', id })
  }
  const props = { node, editable, change, view, onTryConnect: () => { void connect().catch(report) } }
  const board = type === 'storyboardTool'
  const value = typeof data.value === 'string' ? data.value : ''
  const title = typeof data.title === 'string' ? data.title : setting.nodeTitleMap[type as keyof typeof setting.nodeTitleMap]
  return <div className={`relative rounded-2xl hover:ring-2 ring-white/65 ${selected ? 'ring-2' : '[&_.peer]:!pointer-events-none'}`}
    onDoubleClick={(event) => {
      if (!value || board || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return
      if (event.target.closest('button, input, textarea, [contenteditable], [role=button], .react-flow__handle, .peer')) return
      if (['imageLayoutTool', 'poseTool', 'textRedrawTool', 'directorDeskTool', 'audioClipTool', 'videoClipTool', 'highDefinitionVideoTool'].includes(type))
        setPreview(value)
    }}
    style={board ? undefined : { width: node.width ?? 400, height: node.height ?? 400 }}>
    {(setting.handlersMap[type as keyof typeof setting.handlersMap] ?? []).map(port => <LimitHandler key={port.id} {...port} />)}
    {board ? <CollaborativeStoryboardTool {...props} heldByOther={heldByOther} /> :
      type === 'imageLayoutTool' ? <CollaborativeImageLayer {...props} editorRef={layerEditor} /> :
        type === 'videoClipTool' ? <CollaborativeVideoClip {...props} /> :
          isNativeMediaTool(type) ? <NativeMediaTools {...props} /> :
            type === 'imageEditorTool' || type === 'imageInpaintTool' ? <NativePictureEditors {...props} /> :
              type === 'poseTool' || type === 'textRedrawTool' ? <NativePoseAndRedraw {...props} /> :
                <NativeImageTools {...props} />}
    {preview && preview === value && <CanvasAssetPreview visible nodeId={id} urls={[preview]} onClose={() => setPreview(undefined)} />}
    <NodeTitle name={title} nodeId={id} nodeType={type} selected={selected} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
      titleStyle={object(data.titleStyle) ? data.titleStyle : undefined} onEdit={handleEdit} setTitleStyle={handleChangeTitleStyle} />
    {recognitionStatus === 'failure' && status !== 'running' && <div role="status" className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/80 px-3 py-1 text-sm text-white">识别未完成，请重新识别</div>}
    {(pendingTask || status === 'running' || (status === 'failure' && recognitionStatus !== 'failure')) &&
      <div role="status" className="nodrag absolute bottom-2 left-2 z-20 flex items-center gap-2 rounded bg-black/80 px-3 py-1 text-sm text-white">
        {status === 'failure' ? '任务未完成' : '任务进行中'}
        {view.editors && (pendingTask || status === 'running') && <button type="button" className="rounded px-2 hover:bg-white/15"
          onClick={() => void view.editors!.refreshTasks().catch(report)}>查询原任务</button>}
      </div>}
    <NodeToolbar nodeId={id} isVisible={selected && !focus && !heldByOther} position={Position.Top} offset={board ? 96 : 36}>
      <NodeOperation nodeId={id} type={type} url={value} status={status} onCopy={handleCopy} onDelete={handleDelete}
        showUpload={false} />
    </NodeToolbar>
  </div>
}

/** Shared tools use native controls with resident operations. Personal specialist nodes remain previews. */
export function AdvancedToolNode({ id = '', type = '', data = {}, selected }: Props) {
  const view = getCanvasViewBinding()?.collaboration
  const node = useFlowStore(s => s.nodes.find(n => n.id === id))
  if (view) return node ? <SharedTool view={view} source={{ ...node, data, type, selected: selected ?? node.selected }} /> : null
  const value = typeof data.value === 'string' ? data.value : ''
  const kind = object(data.params) ? data.params.lastExportMediaType : undefined
  return <div className="relative w-64 rounded-2xl border border-white/20 bg-[#262626] p-3 text-white">
    {(setting.handlersMap[type as keyof typeof setting.handlersMap] ?? []).map(port => <LimitHandler key={port.id} {...port} />)}
    {typeof data.title === 'string' ? data.title : setting.nodeTitleMap[type as keyof typeof setting.nodeTitleMap]}
    {value && (kind === 'audio' ? <audio src={value} controls /> : type === 'directorDeskTool' && kind !== 'video' ?
      <img src={value} alt="" /> : <video src={value} controls preload="metadata" />)}
  </div>
}
