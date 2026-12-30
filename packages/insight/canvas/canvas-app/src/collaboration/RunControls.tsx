import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Node } from '@xyflow/react'
import { Play } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { canRunAgentGeneration } from '../agent-generation-policy'
import { collaborationMessage } from './error-message'
import type { RunQuote } from './runs'
import type { CollaborationView, CollaborationViewState, RunDisplay } from './view'

const activePhases = new Set<RunDisplay['phase']>(['pending', 'accepted', 'running', 'settling', 'unknown'])
const phaseText: Record<RunDisplay['phase'], string> = {
  pending: '生成提交待确认', accepted: '任务已受理', running: '正在生成', settling: '正在结算',
  succeeded: '生成完成', partial: '部分生成完成', failed: '生成失败', cancelled: '生成已取消', unknown: '生成结果待确认',
}
const blockText: Record<string, string> = {
  MISSING_PROMPT: '请输入提示词后生成', MEMBER_QUOTA_EXCEEDED: '当前成员额度不足，请联系拥有者调整',
  INSUFFICIENT_BALANCE: '画布拥有者的赛点余额不足',
}

function canStart(state: CollaborationViewState, id: string) {
  return state.connected && state.synchronized && state.canExecute === true && !state.hasDraft && !state.saving &&
    !state.conflict && state.occupancy.get(id)?.owned !== false &&
    !(state.runs ?? []).some(run => activePhases.has(run.phase) && (run.nodeIds.includes(id) || run.groupId === id))
}

/** Recheck the displayed estimate and submit a single generation on send. */
export function CollaborationRunControls({
  view,
  node,
  displayedQuote,
  refreshPrice,
  beforeQuote,
  renderTrigger,
}: {
  view: CollaborationView
  node: Node
  displayedQuote?: RunQuote
  refreshPrice?: () => void
  beforeQuote?: () => Promise<void>
  renderTrigger?: (enabled: boolean, busy: boolean, quote: () => void) => ReactNode
}) {
  if (!canRunAgentGeneration(node)) return null
  return <RunControls view={view} nodes={[node]} displayedQuote={displayedQuote}
    refreshPrice={refreshPrice} beforeQuote={beforeQuote} renderTrigger={renderTrigger} />
}

/** Quote and execute a selected workflow or the descendants of a selected group. */
export function CollaborationWorkflowRunControls({ view, nodes }: { view: CollaborationView; nodes: Node[] }) {
  if (!nodes.length || nodes.some(node => node.type === 'group' && 'showRunButton' in node && node.showRunButton === false)) return null
  return <RunControls view={view} nodes={nodes} workflow />
}

function RunControls({
  view,
  nodes,
  workflow = false,
  displayedQuote,
  refreshPrice,
  beforeQuote,
  renderTrigger,
}: {
  view: CollaborationView
  nodes: Node[]
  workflow?: boolean
  displayedQuote?: RunQuote
  refreshPrice?: () => void
  beforeQuote?: () => Promise<void>
  renderTrigger?: (enabled: boolean, busy: boolean, quote: () => void) => ReactNode
}) {
  const ids = nodes.map(node => node.id)
  const selectionKey = JSON.stringify(ids)
  const currentSelection = useRef(selectionKey)
  currentSelection.current = selectionKey
  const groupId = workflow && nodes.length === 1 && nodes[0].type === 'group' ? nodes[0].id : undefined
  const allowed = (value: CollaborationViewState) => ids.every(id => canStart(value, id))
  const running = nodes.some((node) => {
    const task = node.data.taskInfo
    return !!task && typeof task === 'object' && 'status' in task && task.status === 'running'
  })
  const state = useSyncExternalStore(view.subscribe, view.getState, view.getState)
  const [quote, setQuote] = useState<RunQuote>()
  const [quotedSelection, setQuotedSelection] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  const inFlight = useRef(false)
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const run = [...(state.runs ?? [])]
    .reverse()
    .find(item => item.nodeIds.some(id => ids.includes(id)) || (!!item.groupId && ids.includes(item.groupId)))
  const enabled = !!view.generation && !!view.graph && allowed(state) && !running && !busy
  const [invalidated, setInvalidated] = useState(false)
  useEffect(() => {
    if (quote && !busy && (!state.connected || !allowed(state))) setInvalidated(true)
  }, [quote, busy, state, nodes])
  const changed =
    !!quote &&
    (invalidated ||
      quotedSelection !== selectionKey ||
      !view.graph ||
      view.graph.version() !== quote.canvas_version ||
      !allowed(state) ||
      running)

  const getQuote = async () => {
    if (!enabled || inFlight.current || !view.generation || !view.graph) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      await beforeQuote?.()
      if (!mounted.current || selectionKey !== currentSelection.current || !allowed(view.getState())) throw new Error('画布或编辑权限已变化，请重新试算')
      const version = view.graph.version()
      const result = workflow ? await view.generation.quote(ids, { strategy: 'total', ...(groupId ? { groupId } : {}) }) : await view.generation.quote(ids)
      if (!mounted.current) return
      if (
        selectionKey !== currentSelection.current ||
        !allowed(view.getState()) ||
        view.graph.version() !== version ||
        result.canvas_version !== version
      ) {
        setError('画布或编辑权限已变化，请重新试算')
        return
      }
      if (!workflow) {
        if (result.can_submit !== true) {
          setError(blockText[result.block_reason ?? ''] ?? '当前报价暂不可提交，请重新试算')
          return
        }
        if (displayedQuote && (result.discounted_points > displayedQuote.discounted_points ||
            result.billing_account_id !== displayedQuote.billing_account_id)) {
          refreshPrice?.()
          setError('生成费用或付款账号已变化，请核对后重新发送')
          return
        }
        await view.generation.submit(ids, result)
        return
      }
      setInvalidated(false)
      setQuotedSelection(selectionKey)
      setQuote(result)
    } catch (failure) {
      if (mounted.current) setError(collaborationMessage(failure))
    } finally {
      inFlight.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const submit = async () => {
    if (!quote || changed || quote.can_submit !== true || inFlight.current || !view.generation || !view.graph ||
      !allowed(view.getState()) || view.graph.version() !== quote.canvas_version) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      await view.generation.submit(ids, quote)
      if (mounted.current) setQuote(undefined)
    } catch (failure) {
      if (mounted.current) setInvalidated(true)
      if (mounted.current) setError(collaborationMessage(failure))
    } finally {
      inFlight.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const refresh = async () => {
    if (!view.generation || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try { await view.generation.refresh() }
    catch (failure) { if (mounted.current) setError(collaborationMessage(failure)) }
    finally { inFlight.current = false; if (mounted.current) setBusy(false) }
  }
  if (!view.generation) return null
  return <>
    {renderTrigger ? renderTrigger(enabled, busy, () => void getQuote()) : <button type='button' aria-label={workflow ? '执行工作流' : '生成节点'} title={workflow ? '执行工作流' : '生成节点'} disabled={!enabled}
      className='flex h-8 whitespace-nowrap items-center justify-center gap-1 rounded-lg px-2 text-sm hover:bg-fill disabled:opacity-50'
      onClick={() => void getQuote()}>{workflow && <Play size={16} fill='white' aria-hidden />}<span>{busy && !quote ? '请稍候' : workflow ? '开始执行' : '生成'}</span></button>}
    {run && !renderTrigger && <span role='status' className='max-w-32 truncate text-xs' title={run.message || phaseText[run.phase]}>{phaseText[run.phase]}</span>}
    {run?.phase === 'unknown' && <button type='button' disabled={busy} className='rounded px-2 text-xs hover:bg-white/10 disabled:opacity-50' onClick={() => void refresh()}>查询原任务</button>}
    {!quote && error && <span role='alert' className='max-w-48 text-xs'>{error}</span>}
    <Dialog open={!!quote} onOpenChange={(open) => { if (!open && !busy) { setQuote(undefined); setError('') } }}>
      <DialogContent className='w-[calc(100%-2rem)] max-w-md' onOpenAutoFocus={(event) => { event.preventDefault(); cancel.current?.focus() }}>
        <DialogTitle>确认生成</DialogTitle>
        <DialogDescription>本次使用画布拥有者的赛点与会员权益。</DialogDescription>
        {quote && <>
          <p><strong>{quote.discounted_points}</strong> 赛点 {quote.discount_applied && <del>{quote.original_points} 赛点</del>}</p>
          {quote.remaining_quota_points != null && <p>成员剩余额度 {quote.remaining_quota_points} 赛点</p>}
          {quote.can_submit !== true && <p role='alert'>{blockText[quote.block_reason ?? ''] ?? '当前报价暂不可提交，请重新试算'}</p>}
          {changed && <p role='alert'>画布有更新或未保存修改，请关闭此窗口后重新试算</p>}
          {error && <p role='alert'>{error}</p>}
          <div className='flex justify-end gap-2'>
            <button ref={cancel} type='button' disabled={busy} className='rounded px-3 py-2 text-sm hover:bg-white/10 disabled:opacity-50' onClick={() => setQuote(undefined)}>取消</button>
            <button type='button' disabled={busy || changed || quote.can_submit !== true} className='rounded bg-white/15 px-3 py-2 text-sm hover:bg-white/20 disabled:opacity-50' onClick={() => void submit()}>确认使用 {quote.discounted_points} 赛点</button>
          </div>
        </>}
      </DialogContent>
    </Dialog>
  </>
}
