import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { Node } from '@xyflow/react'
import { toast } from 'sonner'
import { useFlowStore } from '@/store/flowStore'
import ToolContent from '@/components/canvasFlow/components/nodeControl/ToolContent'
import ToolCornerActionButton from '@/components/canvasFlow/components/nodeControl/ToolCornerActionButton'
import CanvasAssetPreview from '@/components/canvasFlow/components/CanvasAssetPreview'
import { getCanvasViewBinding } from '../canvas-service-binding'
import { NativeToolRunControl } from './NativeToolRunControl'
import { pictureDraft, pictureDraftKey } from './pictureDraft'
import { collaborationMessage } from './error-message'
import { LocalExportRecoveryNotice } from './LocalExportRecoveryNotice'
import type { JsonObject } from './protocol'
import type { CollaborationView } from './view'
import type { EditorParams } from '@/routes/editor/store/editorStore'
import type { InpaintResolution } from '@/routes/editor/components/Inpaint/InpaintToolbar'

const ImageEditor = lazy(() => import('@/routes/editor'))
const InpaintEditor = lazy(() => import('@/routes/editor/inpaint'))

interface Props {
  node: Node
  editable: boolean
  view: CollaborationView
  change(patch: JsonObject): void
  onTryConnect(): void
}
type ExportSession = NonNullable<EditorParams['collaboration']> & { images: string[] }
type InpaintSession = {
  source: string
  edgeId: string
  prompt: string
  resolution: InpaintResolution
  draft?: ReturnType<typeof pictureDraft>
  guard?: () => boolean
}


/** Native image editor and inpainting controls bound to a shared canvas node. */
export function NativePictureEditors({ node, editable, view, change, onTryConnect }: Props) {
  const nodes = useFlowStore(state => state.nodes)
  const edges = useFlowStore(state => state.edges)
  const canvasId = useFlowStore(state => state.canvasId)
  const source = edges.filter(edge => edge.target === node.id && edge.targetHandle === 'image_target').flatMap((edge) => {
    const input = nodes.find(item => item.id === edge.source && item.type === 'image')
    return typeof input?.data.value === 'string' && input.data.value ? [{ edgeId: edge.id, url: input.data.value }] : []
  })[0]
  const own = typeof node.data.value === 'string' ? node.data.value : ''
  const value = own || source?.url || ''
  const params: Record<string, unknown> = node.data.params && typeof node.data.params === 'object' && !Array.isArray(node.data.params) ? node.data.params as Record<string, unknown> : {}
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<ExportSession>()
  const [recovery, setRecovery] = useState<Awaited<ReturnType<NonNullable<CollaborationView['editors']>['imageExport']>>>()
  const [inpaint, setInpaint] = useState<InpaintSession>()
  const [fenced, setFenced] = useState(false)
  const fencedRef = useRef(false)
  const binding = useRef(getCanvasViewBinding())
  const sourceRef = useRef(source)
  sourceRef.current = source

  useEffect(() => {
    if (!inpaint) return
    const check = () => {
      const state = view.getState()
      // Applying our own receipt can temporarily pause writes without changing the grant.
      const staleInput = state.status === 'ready' && inpaint.guard && !inpaint.guard()
      if (getCanvasViewBinding() !== binding.current || !state.connected || !state.locked || state.selectedId !== node.id ||
          staleInput || sourceRef.current?.url !== inpaint.source || sourceRef.current.edgeId !== inpaint.edgeId) {
        fencedRef.current = true
        setFenced(true)
      }
    }
    check()
    return view.subscribe(check)
  }, [inpaint, node.id, source?.url, source?.edgeId, view])

  const open = async () => {
    if (!editable || busy || getCanvasViewBinding() !== binding.current) return
    if (node.type === 'imageInpaintTool') {
      if (!source) return
      const resolution = params.resolution === '2K' || params.resolution === '4K' ? params.resolution : '1K'
      fencedRef.current = false
      setFenced(false)
      let draft: ReturnType<typeof pictureDraft> | undefined
      let guard: (() => boolean) | undefined
      try {
        guard = view.graph?.parameterGuard?.(node.id)
        if (view.graph && !guard?.()) throw new Error('节点编辑权已变化，请重新选择')
        const scope = view.editors?.draftScope?.(node.id)
        if (scope) draft = pictureDraft(localStorage, pictureDraftKey(scope, node.id, 'inpaint', source.url))
      } catch (error) { toast.error(collaborationMessage(error)); return }
      setInpaint({ source: source.url, edgeId: source.edgeId, prompt: typeof params.prompt === 'string' ? params.prompt : '', resolution, draft, guard })
      return
    }
    if (!view.editors) return
    setBusy(true)
    try {
      const session = await view.editors.imageExport(node.id)
      if (getCanvasViewBinding() !== binding.current || !session.isCurrent()) throw new Error('画布或输入素材已变化，请重新打开编辑器')
      if (session.pending) setRecovery(session)
      setEditor({ ...session, subscribe: view.subscribe })
    } catch (error) { toast.error(collaborationMessage(error)) }
    finally { setBusy(false) }
  }
  const canEditInpaint = !!inpaint && !fenced && editable && source?.edgeId === inpaint.edgeId && source.url === inpaint.source
  return <>
    {recovery && <LocalExportRecoveryNotice recovery={recovery} onClear={() => setRecovery(undefined)} />}
    <div className='relative h-full w-full overflow-hidden rounded-2xl border border-white/25 bg-[#262626]'>
      {value && <img src={value} className='h-full w-full object-contain' alt='' onDoubleClick={() => setPreview(true)} />}
      {!source && node.type === 'imageInpaintTool' && <ToolContent type={node.type} sourceNodeIds={[]} onTryConnect={() => { if (editable) onTryConnect() }} />}
      {(source || node.type === 'imageEditorTool') && <div className='absolute bottom-3 right-3 nodrag'>
        <ToolCornerActionButton toolType={node.type ?? ''} active={editable && !busy} label='点击进入编辑器' stopPropagation onClick={() => void open()} />
      </div>}
    </div>
    {preview && <CanvasAssetPreview visible nodeId={node.id} urls={[value]} onClose={() => setPreview(false)} />}
    {editor && <Suspense fallback={<div role='status'>正在加载图片编辑器</div>}>
      <ImageEditor canvasId={String(canvasId ?? '')} nodeId={node.id} imageList={editor.images} collaboration={editor} onClose={() => setEditor(undefined)} />
    </Suspense>}
    {inpaint && <Suspense fallback={<div role='status'>正在加载局部重绘编辑器</div>}>
      <InpaintEditor canvasId={String(canvasId ?? '')} nodeId={node.id} imageList={[inpaint.source]} onClose={() => setInpaint(undefined)}
        onPrepareChildNode={async () => undefined} onSubmitFailure={() => {}} collaboration={{ editable: canEditInpaint,
          prompt: inpaint.prompt, resolution: inpaint.resolution, draft: inpaint.draft,
          renderRun: view.editors
            ? (request, disabled) => <NativeToolRunControl
              disabled={disabled || !canEditInpaint || view.getState().canExecute === false}
              open={async () => {
                const input = await request()
                if (fencedRef.current || !inpaint.guard?.()) throw new Error('节点或输入已变化，请重新打开编辑器')
                return view.editors!.nativeTool(node.id, { kind: 'inpaint', ...input })
              }} onSubmitted={() => setInpaint(undefined)} /> : undefined,
          onChange: (patch) => {
            const state = view.getState()
            if (
              canEditInpaint &&
                  (!inpaint.guard || inpaint.guard()) &&
                  !fencedRef.current &&
                  getCanvasViewBinding() === binding.current &&
                  state.connected &&
                  state.locked &&
                  state.selectedId === node.id &&
                sourceRef.current?.url === inpaint.source && sourceRef.current.edgeId === inpaint.edgeId) change(patch)
          } }} />
    </Suspense>}
  </>
}
