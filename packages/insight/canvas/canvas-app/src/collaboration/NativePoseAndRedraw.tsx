import { useRef, useState } from 'react'
import { NodeToolbar, Position, type Node } from '@xyflow/react'
import { toast } from 'sonner'
import { useFlowStore } from '@/store/flowStore'
import SendButton from '@/components/canvasFlow/components/promptControl/SendButton'
import { NativeToolRunControl } from './NativeToolRunControl'
import ToolContent from '@/components/canvasFlow/components/nodeControl/ToolContent'
import PoseCreate from '@/components/canvasFlow/components/toolControl/PoseCreate'
import TextRedrawDefinition from '@/components/canvasFlow/components/toolControl/TextRedrawDefinition'
import OcrHighlightOverlay from '@/components/canvasFlow/customNode/tool/OcrHighlightOverlay'
import styles from '@/components/canvasFlow/customNode/tool/index.module.less'
import { collaborationMessage } from './error-message'
import { LocalExportRecoveryNotice } from './LocalExportRecoveryNotice'
import { readOcr } from './toolOcr'
import type { JsonObject } from './protocol'
import type { CollaborationView } from './view'

type Props = { node: Node; view: CollaborationView; editable: boolean; change(patch: JsonObject): void; onTryConnect(): void }
type ExportSession = Awaited<ReturnType<NonNullable<CollaborationView['editors']>['imageExport']>>

/** Edit existing recognition results and manually adjust joints without launching a personal task. */
export function NativePoseAndRedraw({ node, editable, view, change, onTryConnect }: Props) {
  const nodes = useFlowStore(s => s.nodes)
  const edges = useFlowStore(s => s.edges)
  const ids = edges.filter(edge => edge.target === node.id && edge.targetHandle === 'image_target').map(edge => edge.source)
  const image = nodes.find(source => ids.includes(source.id) && source.data.value)?.data.value
  const input = typeof image === 'string' ? image : ''
  const pose = node.type === 'poseTool'
  const params = node.data.params as JsonObject | undefined
  const result = readOcr(node.data.ocrInfo)
  const [hover, setHover] = useState<number | null>(null)
  const ref = useRef<{ intoEdit(): void }>(null)
  const session = useRef<ExportSession | undefined>(undefined)
  const [recovery, setRecovery] = useState<ExportSession>()
  const open = async () => {
    if (!editable || !view.editors || !pose) return
    try {
      const lease = await view.editors.imageExport(node.id)
      if (!lease.isCurrent()) return
      if (lease.pending) setRecovery(lease)
      session.current = lease
      ref.current?.intoEdit()
    } catch (error) { toast.error(collaborationMessage(error)) }
  }
  const value = pose && typeof node.data.value === 'string' && node.data.value ? node.data.value : input
  const mode = input ? 'consult' : 'userDefined'
  return <>
    {recovery && <LocalExportRecoveryNotice recovery={recovery} onClear={() => setRecovery(undefined)} />}
    <div className={styles.tool}>
      {value && (pose ? <img className="h-full w-full rounded-2xl object-contain" src={value} alt="" /> :
        <OcrHighlightOverlay imageUrl={input} recPolys={result?.result?.recPolys} hoverIndex={hover} className="h-full w-full" />)}
      <div className="absolute inset-0">
        <ToolContent type={node.type ?? ''} sourceNodeIds={ids} sourceValue={value} createMode={mode} hasValue={!!value}
          onClick={() => void open()} onTryConnect={onTryConnect} />
      </div>
    </div>
    {node.selected && (pose ? editable : !!input || !!result) && <NodeToolbar isVisible nodeId={node.id} position={pose ? Position.Bottom : Position.Right} align="center">
      <div className="nodrag nowheel rounded-xl bg-popover text-foreground" inert={!editable}>
        {pose ? editable && <div onPointerMove={() => session.current?.recordActivity()}>
          <PoseCreate ref={ref} createMode={mode} imageList={input ? [input] : []}
            onChangeMode={createMode => change({ createMode })} uploadStatus={() => {}} onSuccess={() => {}}
            onExport={file => session.current!.save(file)} />
          {input && <p className="px-3 pb-2 text-xs">共享画布支持手动调整关节，未启用自动识别。</p>}
        </div> : <>
          <TextRedrawDefinition hideSend renderSend={allowed => view.editors && <NativeToolRunControl
            disabled={!editable || !allowed || view.getState().canExecute === false}
            open={async () => { await view.graph?.flushParameters?.(node.id); return view.editors!.nativeTool(node.id) }}
            trigger={({ begin, disabled, busy }) => <SendButton isExcute={busy} allowSend={!disabled}
              caculatePoint={0} quoteBeforeSend onClick={begin} />} />} ocrInfo={result} status="" execute={false} caculatePoint={0} hasImage={!!input}
          resolution={typeof params?.resolution === 'string' ? params.resolution : undefined}
          onParamsChange={({ resolution }) => { if (resolution) change({ resolution }) }}
          onEditTextsChange={editTexts => change({ editTexts })} onHoverIndex={setHover} onGenerate={() => {}} />
          {input && view.editors && <div className="flex items-center gap-2 px-3 pb-2 text-xs">
            {!result && <span>请先识别图片中的文字</span>}
            <NativeToolRunControl disabled={!editable || view.getState().canExecute === false}
              label="文字识别" open={() => view.editors!.nativeTool(node.id, { kind: 'ocr' })} />
          </div>}
        </>}
      </div>
    </NodeToolbar>}
  </>
}
