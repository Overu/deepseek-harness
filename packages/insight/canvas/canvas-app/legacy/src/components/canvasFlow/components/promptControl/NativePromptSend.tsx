import { skipToken, useQuery } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import pointImage from '@/assets/images/point.png'
import type { Node } from '@xyflow/react'
import type { CollaborationView } from '../../../../../../src/collaboration/view'
import { useFlowStore } from '@/store/flowStore'
import { getCanvasViewBinding } from '../../../../../../src/canvas-service-binding'
import { CollaborationRunControls } from '../../../../../../src/collaboration/RunControls'
import { flushNativeEdits } from '../../../../../../src/collaboration/nativeEdits'
import SendButton from './SendButton'

/** Run the native prompt through the current canvas execution service. */
export function NativePromptSend({
  id,
  isExcute,
  allowSend,
  caculatePoint,
  originalPoint,
  onClick,
  pointLoading,
  disabledReason,
  flushPrompt,
  collaborationQuoteEnabled = true,
}: {
  id: string
  isExcute: boolean
  allowSend: boolean
  caculatePoint: number
  originalPoint?: number | null
  onClick: () => void
  pointLoading: boolean
  disabledReason?: React.ReactNode | { currentTextLen: number; maxPrompt: number }
  flushPrompt: () => void
  collaborationQuoteEnabled?: boolean
}) {
  const node = useFlowStore(state => state.nodes.find(item => item.id === id))
  const binding = getCanvasViewBinding()
  const view = binding?.collaboration
  if (!view)
    return <SendButton
      isExcute={isExcute}
      allowSend={allowSend}
      caculatePoint={caculatePoint}
      originalPoint={originalPoint}
      onClick={onClick}
      pointLoading={pointLoading}
      disabledReason={disabledReason}
    />
  if (!node) return null
  return <SharedPromptSend
    view={view}
    node={node}
    canvasId={binding!.canvasId}
    id={id}
    isExcute={isExcute}
    allowSend={allowSend}
    quoteEnabled={collaborationQuoteEnabled}
    disabledReason={disabledReason}
    flushPrompt={flushPrompt}
  />
}

function SharedPromptSend({ view, node, canvasId, id, isExcute, allowSend, quoteEnabled, disabledReason, flushPrompt }: {
  view: CollaborationView
  node: Node
  canvasId: string
  id: string
  isExcute: boolean
  allowSend: boolean
  quoteEnabled: boolean
  disabledReason?: React.ReactNode | { currentTextLen: number; maxPrompt: number }
  flushPrompt: () => void
}) {
  const state = useSyncExternalStore(view.subscribe, view.getState, view.getState)
  const version = view.graph?.version()
  const task = node.data.taskInfo
  const running = isExcute || (!!task && typeof task === 'object' && 'status' in task && task.status === 'running')
  const active = (state.runs ?? []).some(run => ['pending', 'accepted', 'running', 'settling', 'unknown'].includes(run.phase) && run.nodeIds.includes(id))
  const available =
    !running &&
    !active &&
    !!view.generation &&
    !!version &&
    quoteEnabled &&
    state.connected &&
    state.synchronized &&
    state.canExecute === true &&
    !state.hasDraft && !state.saving && !state.nativePending && !state.conflict
  const price = useQuery({
    queryKey: ['canvas-node-quote', canvasId, state.actorUserId, id, version],
    queryFn: available ? () => view.generation!.estimate(id) : skipToken, enabled: available, retry: false,
    staleTime: 0, gcTime: 30_000, refetchOnWindowFocus: false,
  })
  const quote = available && !price.isError && price.data?.canvas_version === version ? price.data : undefined
  const pointLabel = <div className='flex items-center gap-1 leading-none' title={quote?.block_reason === 'MISSING_PROMPT' ? '预估赛点，补充提示词后重新报价' : undefined}>
    <img src={pointImage} alt='赛点' />
    {available && price.isFetching ? <LoaderCircle size={14} className='animate-spin' aria-label='正在试算赛点' /> : <>
      {quote ? <div>{quote.discounted_points}</div> : <span aria-label={price.isError ? '报价失败，点击发送重新试算' : '暂无报价'}>—</span>}
      {quote?.discount_applied && <div className='text-[color:hsl(var(--sidebar-primary-foreground))]'>/<s>{quote.original_points}</s></div>}
    </>}
  </div>
  return <CollaborationRunControls view={view} node={node} displayedQuote={quote}
    refreshPrice={() => void price.refetch()} beforeQuote={async () => {
      flushPrompt()
      await flushNativeEdits(view, id)
    }}
    renderTrigger={(enabled, busy, quote) => <SendButton
      isExcute={isExcute || busy}
      allowSend={allowSend && enabled && !busy && !price.isFetching}
      caculatePoint={0}
      collaborationPrice={pointLabel}
      onClick={quote}
      disabledReason={disabledReason}
    />}
  />
}
