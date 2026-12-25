import { useState, useSyncExternalStore } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useFlowStore } from '@/store/flowStore'
import { collaborationMessage } from './error-message'
import { formalChoices, readSharedSeedanceDraft, type FormalAction } from './seedanceFormal'
import type { RunQuote } from './runs'
import type { CollaborationView } from './view'

/** Quote one formal resolution against the currently locked draft, then confirm its price. */
export function SeedanceFormalControl({ nodeId, view }: { nodeId: string; view: CollaborationView }) {
  const state = useSyncExternalStore(view.subscribe, view.getState, view.getState)
  const node = useFlowStore(store => store.nodes.find(item => item.id === nodeId))
  const modelsMap = useFlowStore(store => store.modelsMap)
  const modelNodePermission = useFlowStore(store => store.modelNodePermission)
  const draft = readSharedSeedanceDraft(node?.data.seedanceDraft, node?.data.value)
  const choices = draft ? formalChoices({ modelsMap, modelNodePermission }, draft) : []
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<{ action: FormalAction; quote: RunQuote }>()
  if (!draft || !view.generation) return null
  const expired = draft.expiresAt <= Date.now()
  const enabled = state.connected && state.synchronized && state.canEdit && state.canExecute && !expired && !busy
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await work() } catch (failure) { setError(collaborationMessage(failure)) }
    finally { setBusy(false) }
  }
  const price = (resolution: string) => void run(async () => {
    setPending(undefined)
    await view.select(nodeId)
    await view.graph?.flushParameters?.(nodeId)
    const action: FormalAction = { type: 'createFormal', sourceId: nodeId, nodeId: crypto.randomUUID(), edgeId: crypto.randomUUID(), resolution }
    const quote = await view.generation!.quoteFormal(action)
    setPending({ action, quote })
  })
  return <>
    <div className='nodrag absolute left-2 top-2 rounded bg-black/70 px-2 py-1 text-xs text-white'>Draft</div>
    <button type='button' className='nodrag absolute right-2 top-2 rounded bg-black/70 px-2 py-1 text-xs text-white disabled:opacity-50'
      disabled={!enabled} onClick={() => { setOpen(true); setPending(undefined); setError('') }}>{expired ? '样片已过期' : '生成正片'}</button>
    <Dialog open={open} onOpenChange={(next) => { if (!busy) { setOpen(next); if (!next) setPending(undefined) } }}>
      <DialogContent className='max-w-md'>
        <DialogTitle>生成正片</DialogTitle>
        <DialogDescription>选择分辨率并确认赛点。样片将在 {new Date(draft.expiresAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })} 过期。</DialogDescription>
        {!choices.length && <p>暂无可用分辨率</p>}
        <div className='flex flex-wrap gap-2'>{choices.map(choice => <button key={choice.value} type='button' disabled={!enabled}
          onClick={() => price(choice.value)} className='rounded px-3 py-2 text-sm hover:bg-white/10 disabled:opacity-50'>{choice.label}</button>)}</div>
        {error && <p role='alert'>{error}</p>}
        {pending && <div><p>本次使用 {pending.quote.discounted_points} 赛点</p>
          <button type='button' disabled={!enabled} className='rounded bg-white/15 px-3 py-2 text-sm disabled:opacity-50'
            onClick={() =>
              void run(async () => {
                await view.generation!.submitFormal(pending.action, pending.quote); setPending(undefined); setOpen(false)
              })
            }
          >
            确认使用 {pending.quote.discounted_points} 赛点
          </button>
        </div>}
      </DialogContent>
    </Dialog>
  </>
}
