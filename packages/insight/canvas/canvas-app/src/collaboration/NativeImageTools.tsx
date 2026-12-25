import { useEffect, useMemo, useRef, useState } from 'react'
import { NodeToolbar, Position, type Node } from '@xyflow/react'
import { useFlowStore } from '@/store/flowStore'
import ToolContent from '@/components/canvasFlow/components/nodeControl/ToolContent'
import CanvasAssetPreview from '@/components/canvasFlow/components/CanvasAssetPreview'
import SendButton from '@/components/canvasFlow/components/promptControl/SendButton'
import HighDefinition from '@/components/canvasFlow/components/toolControl/HighDefinition'
import HighDefinitionVideo from '@/components/canvasFlow/components/toolControl/HighDefinitionVideo'
import MultiView from '@/components/canvasFlow/components/toolControl/MultiView'
import PanoramaPromptModel from '@/components/canvasFlow/customNode/tool/panorama/PanoramaPromptModel'
import PanoramaViewer, { type PanoramaViewerHandle } from '@/components/canvasFlow/customNode/tool/panorama/PanoramaViewer'
import { PANORAMA_DEFAULT_ASPECT_RATIO, type PanoramaAspectRatio, type PanoramaViewState } from '@/components/canvasFlow/customNode/tool/panorama/panoramaUtil'
import ImageExtension from '@/routes/editor/extension'
import type { JsonObject } from './protocol'
import type { CollaborationView } from './view'
import { NativeToolRunControl } from './NativeToolRunControl'
import { pictureDraft, pictureDraftKey } from './pictureDraft'
import { toast } from 'sonner'
import { collaborationMessage } from './error-message'

export interface NativeImageToolsProps {
  node: Node
  editable: boolean
  change(patch: JsonObject): void
  onTryConnect(): void
  view?: CollaborationView
}

const noSubmit = () => {}
const numberOr = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback

/** Render native image tool controls against the confirmed shared node. */
export function NativeImageTools({ node, editable, change, onTryConnect, view }: NativeImageToolsProps) {
  const nodes = useFlowStore(state => state.nodes)
  const edges = useFlowStore(state => state.edges)
  const canvasId = useFlowStore(state => state.canvasId)
  const [preview, setPreview] = useState(false)
  const [panorama, setPanorama] = useState<{ url: string; mode: 'embedded' | 'fullscreen'; initial?: PanoramaViewState | null }>()
  const viewer = useRef<PanoramaViewerHandle>(null)
  const [extension, setExtension] = useState<string>()
  const extensionSession = useRef<{ guard: () => boolean; draft?: ReturnType<typeof pictureDraft> } | undefined>(undefined)
  const [ratio, setRatio] = useState<PanoramaAspectRatio>(PANORAMA_DEFAULT_ASPECT_RATIO)
  const sourceIds = edges.filter(edge => edge.target === node.id && edge.targetHandle !== 'text_target').map(edge => edge.source)
  const sources = sourceIds.flatMap(id => nodes.filter(source => source.id === id && typeof source.data.value === 'string' && source.data.value))
  const sourceValue = typeof sources[0]?.data.value === 'string' ? sources[0].data.value : ''
  const ownValue = typeof node.data.value === 'string' ? node.data.value : ''
  const value = ownValue || sourceValue
  const params = node.data.params && typeof node.data.params === 'object' && !Array.isArray(node.data.params) ? node.data.params as JsonObject : {}
  const task = node.data.taskInfo && typeof node.data.taskInfo === 'object' && 'status' in node.data.taskInfo ? node.data.taskInfo.status : ''
  const status = typeof task === 'string' ? task : ''
  const disabled = !editable || status === 'running'
  const update = (patch: JsonObject) => { if (!disabled) change(patch) }
  const isVideo = node.type === 'highDefinitionVideoTool'
  const isPanorama = node.type === 'panoramaTool'
  const viewing = isPanorama && !!ownValue && panorama?.url === ownValue
  const switchViewer = (mode: 'embedded' | 'fullscreen') => setPanorama({ url: ownValue, mode, initial: viewer.current?.getViewState() })
  const selected = !!node.selected
  const imageList = useMemo(() => sourceValue ? [sourceValue] : [], [sourceValue])
  const props = { data: { ...node.data, params: { prompt: '', ...params } }, id: node.id }

  const inputKey = JSON.stringify([sourceValue, edges.filter(edge => edge.target === node.id).map(edge => [edge.id, edge.source])])
  const sharedState = view?.getState()
  const active = view ? !!sharedState?.connected && !!sharedState.locked && sharedState.selectedId === node.id &&
    (!extension || sharedState.status === 'connecting' || !!extensionSession.current?.guard()) : editable
  useEffect(() => { if (!active || extension !== inputKey) setExtension(undefined) }, [active, extension, inputKey])
  const openExtension = () => {
    if (disabled || !sourceValue) return
    if (view) {
      try {
        const guard = view.graph?.parameterGuard?.(node.id)
        if (!guard?.()) throw new Error('节点编辑权已变化，请重新选择')
        const scope = view.editors?.draftScope?.(node.id)
        const draft = scope ? pictureDraft(localStorage, pictureDraftKey(scope, node.id, 'extension', sourceValue)) : undefined
        extensionSession.current = { guard, draft }
      } catch (error) { toast.error(collaborationMessage(error)); return }
    }
    setExtension(inputKey)
  }

  const renderSend = (allowed: boolean, flush?: () => void) => view?.editors && <NativeToolRunControl
    disabled={disabled || !allowed || view.getState().canExecute === false}
    open={async () => {
      await view.graph?.flushParameters?.(node.id)
      return view.editors!.nativeTool(node.id)
    }}
    trigger={({ begin, disabled: blocked, busy }) => <SendButton isExcute={busy} allowSend={!blocked}
      caculatePoint={0} quoteBeforeSend onClick={() => { flush?.(); begin() }} />} />
  let controls: React.ReactNode = null
  if (node.type === 'highDefinitionTool' && sourceValue) controls = <HighDefinition key={String(params.resolution ?? '2K')} hideSend renderSend={renderSend} status={status} initialResolution={typeof params.resolution === 'string' ? params.resolution : undefined} caculatePoint={0} execute={false} imageList={imageList} onLayerClick={noSubmit} onParamsChange={(value) => { if (value.resolution) update({ resolution: value.resolution }) }} />
  if (node.type === 'highDefinitionVideoTool' && sourceValue) controls = <HighDefinitionVideo key={String(params.resolution ?? '720p')} hideSend renderSend={renderSend} status={status} initialResolution={typeof params.resolution === 'string' ? params.resolution : undefined} caculatePoint={0} execute={false} videoList={imageList} onLayerClick={noSubmit} onParamsChange={(value) => { if (value.resolution) update({ resolution: value.resolution }) }} />
  if (node.type === 'multiViewTool' && sourceValue) controls = <MultiView hideSend renderSend={renderSend} status={status} isExcute={false} caculatePoint={0} imageList={imageList} horizontal={numberOr(params.horizontalAngle, 0)} vertical={numberOr(params.verticalAngle, 0)} zoom={numberOr(params.zoom, 5)} onLayerClick={noSubmit} onParamsChange={noSubmit} onInteractiveChange={value => update({ horizontalAngle: value.horizontal, verticalAngle: value.vertical, zoom: value.zoom })} />
  if (isPanorama) controls = <PanoramaPromptModel hideSend renderSend={renderSend} props={props} status={status} isExcute={false} caculatePoint={0} onChangePrompt={prompt => update({ prompt })} onSelectChange={(key, value) => { if (key === 'modelType' || key === 'resolution') update({ [key]: value }) }} onSend={noSubmit} />

  return <>
    <div className='relative h-full w-full overflow-hidden rounded-2xl border border-white/25 bg-[#262626]'>
      {!viewing && value && (isVideo ? <video src={value} controls preload='metadata' className='h-full w-full object-contain' /> : <img src={value} draggable={false} className='h-full w-full object-contain' onDoubleClick={() => setPreview(true)} />)}
      {!isPanorama && <div className='absolute inset-0 pointer-events-none [&_.peer]:pointer-events-auto'><ToolContent type={node.type ?? ''} sourceNodeIds={sourceIds} sourceValue={sourceValue} hasValue={!!value} onTryConnect={() => { if (!disabled) onTryConnect() }} onClick={() => { if (node.type === 'sizeAdaptTool') openExtension() }} /></div>}

      {isPanorama && ownValue && !viewing && <button className='nodrag absolute bottom-3 right-3 rounded-lg bg-black/70 px-3 py-2 text-white' type='button' onClick={() => switchViewer('embedded')}>进入全景</button>}
      {viewing && panorama && <PanoramaViewer key={panorama.mode + ownValue} ref={viewer} imageUrl={ownValue} visible mode={panorama.mode}
        aspectRatio={ratio} onAspectRatioChange={setRatio} initialView={panorama.initial}
        onFullscreen={() => switchViewer('fullscreen')}
        onClose={() => panorama.mode === 'fullscreen' ? switchViewer('embedded') : setPanorama(undefined)} />}
    </div>
    {selected && controls && <NodeToolbar nodeId={node.id} position={Position.Bottom} isVisible align='center'><div className='nodrag nowheel rounded-lg border border-white/10 bg-[#262626]' aria-disabled={disabled} inert={disabled}>{controls}</div></NodeToolbar>}
    {preview && value && <CanvasAssetPreview
      visible
      nodeId={ownValue ? node.id : sources[0]?.id ?? node.id}
      urls={[value]}
      onClose={() => setPreview(false)}
    />}
    {extension === inputKey && active && <ImageExtension canvasId={String(canvasId ?? '')} nodeId={node.id} imageList={imageList}
      onClose={() => setExtension(undefined)}
      onSaveConfiguration={imageParam =>
        update({ imageParam: JSON.parse(JSON.stringify(imageParam)) as JsonObject })
      }
      collaboration={view?.editors && extensionSession.current ? {
        draft: extensionSession.current.draft,
        renderRun: (request, locked) => <NativeToolRunControl
          disabled={locked || disabled || sharedState?.canExecute === false}
          open={async () => {
            if (!extensionSession.current?.guard()) throw new Error('节点或输入已变化，请重新打开编辑器')
            const input = request()
            return view.editors!.nativeTool(node.id, { kind: 'extension', source: input.source,
              imageParam: JSON.parse(JSON.stringify(input.imageParam)) as JsonObject })
          }} onSubmitted={() => setExtension(undefined)} />,
      } : undefined} />}

  </>
}
