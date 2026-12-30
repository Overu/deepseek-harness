import { type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import { NodeToolbar, Position, type Node } from '@xyflow/react'
import { useFlowStore } from '@/store/flowStore'
import SendButton from '@/components/canvasFlow/components/promptControl/SendButton'
import { PersonalImageLayerPanel } from './PersonalImageLayerPanel'
import { NativeToolRunControl } from './NativeToolRunControl'
import ToolContent from '@/components/canvasFlow/components/nodeControl/ToolContent'
import ToolCornerActionButton from '@/components/canvasFlow/components/nodeControl/ToolCornerActionButton'
import LayerPromptEditor, { type LayerPromptEditorHandle } from './imageLayerControls/LayerPromptEditor'
import LayerRegionPicker from './imageLayerControls/LayerRegionPicker'
import { getImageLayeringInput, getLayerRegions, readImageLayeringSource, IMAGE_LAYERING_MAX_SHORT_SIDE, resetLayerPromptRegions, type ImageLayeringInputSnapshot, type LayerPromptDoc } from './imageLayerControls/imageLayoutParams'
import { initialLayerDocument, imageLayerDocument, matchesLayerInput } from './imageLayerInput'
import { collaborationMessage } from './error-message'
import type { CollaborationView } from './view'
import type { JsonObject } from './protocol'

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
interface Props {
  editorRef?: RefObject<LayerPromptEditorHandle | null>
  node: Node
  editable: boolean
  change(patch: JsonObject): boolean | void
  onTryConnect(): void
}

interface PersonalLayer {
  actor?: { userId: string; environment: string }
  active(): boolean
  upload(file: File): Promise<string>
  running: boolean
  run(snapshot: ImageLayeringInputSnapshot, prompt: string): Promise<void>
}

type LayerProps = Props & ({ view: CollaborationView; personal?: never } | { view?: never; personal: PersonalLayer })

/** Native layer editor. The stored document stays bound to the selected source and connection. */
export function CollaborativeImageLayer({ node, editable, change, onTryConnect, view, personal, editorRef }: LayerProps) {
  const nodes = useFlowStore(state => state.nodes)
  const edges = useFlowStore(state => state.edges)
  const links = edges.filter(edge => edge.target === node.id && edge.targetHandle === 'image_target')
  const edge = links.length === 1 ? links[0] : undefined
  const source = nodes.find(item => item.id === edge?.source && item.type === 'image')
  const url = typeof source?.data.value === 'string' ? source.data.value : ''
  const key = JSON.stringify([node.id, edge?.id, edge?.data, source?.id, source?.data, url])
  const active = useRef({ key, editable })
  active.current = { key, editable }
  const grant = editable ? (personal?.active ?? view?.graph?.parameterGuard?.(node.id)) : undefined
  const params = object(node.data.params) ? node.data.params : {}
  const saved = object(params.layerPrompt) ? params.layerPrompt : undefined
  const savedDoc = imageLayerDocument(saved?.doc)
  const edgeData = object(edge?.data) ? edge.data : {}
  const sourceParams = object(source?.data.params) ? source.data.params : {}
  const fileChange = object(sourceParams.imageFileChange) ? sourceParams.imageFileChange : {}
  const connectionId = typeof edgeData.imageLayerInputId === 'string' ? edgeData.imageLayerInputId : undefined
  const fileChangeId = typeof fileChange.id === 'string' ? fileChange.id : undefined
  const matching = !!saved && !!source && !!edge && matchesLayerInput(saved, source.id, edge.id, url, connectionId, fileChangeId) &&
    typeof saved.sourceImage === 'string' && saved.maxShortSide === IMAGE_LAYERING_MAX_SHORT_SIDE &&
    object(saved.sourcePreparation) && saved.sourcePreparation.status === 'ready' &&
    typeof saved.sourcePreparation.width === 'number' && typeof saved.sourcePreparation.height === 'number'
  const canPrepareSaved = !!saved && !!savedDoc && !!source && !!edge && saved.sourceImage === url &&
    matchesLayerInput(saved, source.id, edge.id, url, connectionId, fileChangeId) &&
    (saved.maxShortSide === undefined || saved.maxShortSide === IMAGE_LAYERING_MAX_SHORT_SIDE)
  const width = matching && object(saved?.sourcePreparation) && typeof saved.sourcePreparation.width === 'number' ? saved.sourcePreparation.width : 0
  const height = matching && object(saved?.sourcePreparation) && typeof saved.sourcePreparation.height === 'number' ? saved.sourcePreparation.height : 0
  const image = matching && typeof saved?.sourceImage === 'string' ? saved.sourceImage : url
  const valid = !!savedDoc && !!getImageLayeringInput({ sourceImage: image, width, height, shortside: Math.min(width, height) })
  const [selecting, setSelecting] = useState(false)
  const [region, setRegion] = useState<string | null>(null)
  const [preparing, setPreparing] = useState<string>()
  const [failure, setFailure] = useState<{ key: string; message: string }>()
  const [clearRegions, setClearRegions] = useState<string>()
  const fallback = useRef<LayerPromptEditorHandle>(null)
  const editor = editorRef ?? fallback
  useEffect(() => { setSelecting(false); setRegion(null); setClearRegions(undefined); setFailure(undefined) }, [key, node.selected])
  useEffect(() => { if (!editable) { setSelecting(false); setRegion(null) } }, [editable])
  const current = savedDoc
  const regions = useMemo(() => current ? getLayerRegions(current) : [], [current])
  const resetInput = !!savedDoc && saved?.version === 1 && !matching && !canPrepareSaved && !!url
  const preparationKey = JSON.stringify([key, saved, params.prompt, personal?.actor])
  const blocked = resetInput && regions.length > 0 && clearRegions !== preparationKey
  const busy = preparing === preparationKey
  const error = failure?.key === preparationKey ? failure.message : undefined
  const write = (next: LayerPromptDoc, input = { width, height }, preparedImage = valid ? image : url) => {
    if (!editable || !grant?.() || active.current.key !== key || !active.current.editable || !edge || !source || !url) return false
    const layerPrompt = {
      ...(resetInput ? {} : saved),
      version: 1,
      sourceImage: preparedImage,
      inputSourceImage: url,
      inputNodeId: source.id,
      inputEdgeId: edge.id,
      ...(connectionId && { inputConnectionId: connectionId }), ...(fileChangeId && { inputFileChangeId: fileChangeId }),
      maxShortSide: IMAGE_LAYERING_MAX_SHORT_SIDE, sourcePreparation: { status: 'ready', width: input.width, height: input.height }, doc: next }
    return change({ layerPrompt: JSON.parse(JSON.stringify(layerPrompt)) as JsonObject }) !== false
  }
  const initialDoc = () => savedDoc && resetInput ? resetLayerPromptRegions(savedDoc) : savedDoc ?? initialLayerDocument(params)
  // A shared resize temporarily disables editing while its upload holds the source and tool locks.
  const enabled = !!node.selected && !!url && !valid && !blocked && !error && (!saved || canPrepareSaved || resetInput)
    && (editable || (!!view && busy))
  useEffect(() => {
    if (!enabled || !grant?.()) {
      setPreparing(undefined)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const check = () => {
      if (signal.aborted || !grant() || active.current.key !== key) throw new Error('分层输入或节点编辑状态已变化')
    }
    const prepare = async () => {
      const original = await readImageLayeringSource(url)
      check()
      let input = original
      if (original.shortside > IMAGE_LAYERING_MAX_SHORT_SIDE) {
        const { resizeImageByShortSide } = await import('./imageLayerControls/imageLayerInputImage')
        check()
        const resized = await resizeImageByShortSide(url, IMAGE_LAYERING_MAX_SHORT_SIDE, { signal, upload: async (file) => {
          check()
          if (!active.current.editable) throw new Error('节点编辑状态已变化')
          if (personal) return { url: await personal.upload(file) }
          if (!view.editors?.prepareLayer) throw new Error('当前画布无法上传缩图')
          return { url: await view.editors.prepareLayer(node.id, url, file) }
        } })
        check()
        input = await readImageLayeringSource(resized)
        check()
      }
      if (!getImageLayeringInput(input)) throw new Error('分层图片尺寸无效')
      if (!write(initialDoc(), input, input.sourceImage)) throw new Error('分层输入或节点编辑状态已变化')
    }
    setPreparing(preparationKey)
    void prepare().catch((error) => {
      if (!signal.aborted) setFailure({ key: preparationKey, message: collaborationMessage(error) })
    }).finally(() => {
      if (!signal.aborted) setPreparing(undefined)
    })
    return () => controller.abort()
  }, [enabled, preparationKey, view])
  return <>
    <div className='relative h-full w-full overflow-hidden rounded-2xl border border-white/25 bg-[#262626]'>
      {url && <img src={image} alt='' draggable={false} className='h-full w-full rounded-2xl object-contain' />}
      {!url && <ToolContent type='imageLayoutTool' sourceNodeIds={[]} onTryConnect={() => { if (editable) onTryConnect() }} />}
      {valid && current && (selecting || region) && <LayerRegionPicker dimensions={{ width, height }} regions={regions}
        activeRegionId={region} disabled={!selecting || !editable} onActiveRegionChange={setRegion}
        onAddRegion={rect => editor.current?.addRegion(rect)} onChangeRegion={(id, rect) => editor.current?.updateRegion(id, rect)}
        onRemoveRegion={id => editor.current?.removeRegion(id)} />}
      {node.selected && editable && valid && <div className='nodrag absolute bottom-3 right-3 z-30'><ToolCornerActionButton
        toolType='imageLayoutTool' active label={selecting ? '完成框选' : '框选分层'} stopPropagation onClick={() => setSelecting(value => !value)} /></div>}
    </div>
    {node.selected && (url || saved) && <NodeToolbar nodeId={node.id} position={Position.Bottom} isVisible>
      <div className='nodrag nowheel grid w-[42rem] max-w-[calc(100vw_-_2rem)] grid-cols-[minmax(0,1fr)] rounded-2xl border border-outline-default dark:border-border bg-popover p-4 text-foreground' inert={!editable}>
        {busy && !valid && <p role='status'>正在读取图片…</p>}
        {blocked && <div role='status'><p>当前入图已变化，旧选区仍绑定原图</p>
          <button type='button' disabled={!editable} onClick={() => setClearRegions(preparationKey)}>清除旧选区</button></div>}
        {error && <div role='alert'><p>{error}</p>
          <button type='button' disabled={!editable} onClick={() => setFailure(undefined)}>重试准备图片</button></div>}
        {saved && !valid && !canPrepareSaved && !resetInput && <p role='status'>分层文档或输入图片已变化，请在基线画布核对原选区。</p>}
        {valid && current && personal?.actor && <PersonalImageLayerPanel actor={personal.actor}
          source={{ sourceImage: image, width, height, shortside: Math.min(width, height) }}
          doc={current} editor={editor} disabled={!editable || busy} running={personal.running} activeRegionId={region}
          onActiveRegionChange={setRegion} onDocChange={next => write(next)} onRun={personal.run} />}
        {valid && current && view && <LayerPromptEditor ref={editor} doc={current} sourceImage={image} sourceDimensions={{ width, height }}
          previewEnabled disabled={!editable} activeRegionId={region} onActiveRegionChange={setRegion} hasStoredPrompt
          onDocChange={next => write(next)} />}
        {view?.editors && valid && <div className='flex justify-end'><NativeToolRunControl
          disabled={!editable || !valid || !current || busy || view.getState().canExecute === false}
          open={async () => {
            const instance = editor.current
            if (!instance || !await instance.flush() || editor.current !== instance || !grant?.())
              throw new Error('分层提示词尚未保存，请结束输入后重新试算')
            await view.graph?.flushParameters?.(node.id)
            if (!grant()) throw new Error('节点编辑状态已变化，请重新选择')
            return view.editors!.nativeTool(node.id)
          }}
          trigger={({ begin, disabled, busy: quoting }) => <SendButton isExcute={quoting} allowSend={!disabled}
            caculatePoint={0} quoteBeforeSend onClick={begin} />} /></div>}
      </div>
    </NodeToolbar>}
  </>
}
