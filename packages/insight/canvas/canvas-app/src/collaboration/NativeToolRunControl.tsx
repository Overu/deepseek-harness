import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { collaborationMessage } from './error-message'
import type { NativeToolSession } from './nativeToolRun'
import type { ToolQuote } from './toolRuns'

/** Acquire the tool lease, quote the confirmed inputs, and request explicit confirmation. */
export function NativeToolRunControl({
  open,
  disabled = false,
  onSubmitted,
  label,
  trigger,
}: {
  label?: string
  open(): Promise<NativeToolSession>
  disabled?: boolean
  onSubmitted?(): void
  trigger?(props: { begin(): void; disabled: boolean; busy: boolean }): ReactNode
}) {
  const [session, setSession] = useState<NativeToolSession>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const opening = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const begin = async () => {
    if (disabled || opening.current || session) return
    opening.current = true; setBusy(true); setError('')
    try {
      const next = await open()
      if (mounted.current) setSession(next)
      else await next.close()
    } catch (failure) { if (mounted.current) setError(collaborationMessage(failure)) }
    finally { opening.current = false; if (mounted.current) setBusy(false) }
  }
  return <>
    {trigger ? trigger({ begin: () => void begin(), disabled: disabled || busy || !!session, busy }) : <button type='button' disabled={disabled || busy || !!session} className='rounded-lg bg-white/15 px-3 py-2 text-sm disabled:opacity-50'
      onClick={() => void begin()}>{busy ? '请稍候' : label ?? '试算'}</button>}
    {error && <span role='alert'>{error}</span>}
    {session && <QuoteDialog label={label} session={session} onSubmitted={onSubmitted} onClosed={() => setSession(undefined)} />}
  </>
}

function QuoteDialog({
  session,
  onClosed,
  onSubmitted,
  label,
}: {
  label?: string
  session: NativeToolSession
  onClosed(): void
  onSubmitted?(): void
}) {
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState)
  const [quote, setQuote] = useState<ToolQuote>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const live = useRef(true)
  const closed = useRef(false)
  const started = useRef(false)
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    live.current = true
    if (!started.current) {
      started.current = true
      void session.quote().then((value) => { if (live.current) setQuote(value) }, (failure) => {
        if (live.current) setError(collaborationMessage(failure))
      }).finally(() => { if (live.current) setBusy(false) })
    }
    return () => {
      live.current = false
      queueMicrotask(() => { if (!live.current && !closed.current && !pending.current) void session.close().catch(session.reportError) })
    }
  }, [session])
  const changed = !state.active || !state.canExecute || !!quote && state.version !== quote.canvas_version
  const close = async (submitted = false) => {
    if (pending.current) return
    pending.current = true; closed.current = true
    try { await session.close() } catch (failure) { session.reportError(failure) }
    if (live.current) {
      onClosed()
      if (submitted) onSubmitted?.()
    }
  }
  const submit = async () => {
    if (!quote?.can_submit || changed || pending.current) return
    pending.current = true; setBusy(true); setError('')
    try { await session.submit(quote) }
    catch (failure) { if (live.current) { setError(collaborationMessage(failure)); setQuote(undefined) }; return }
    finally {
      pending.current = false
      if (live.current) setBusy(false)
      else await close()
    }
    if (!live.current) return
    await close(true)
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) void close() }}>
    <DialogContent className='z-[10050] w-[calc(100%-2rem)] max-w-md' onOpenAutoFocus={(event) => { event.preventDefault(); cancel.current?.focus() }}>
      <DialogTitle>确认{label ?? '生成'}</DialogTitle>
      {label && <p>重新识别会替换当前节点的识别结果和相关编辑。</p>}
      <DialogDescription>{quote?.pricing_scope === 'STORYBOARD_IMAGES' ? '报价为所选分镜图片的合计费用。' : ''}本次使用画布拥有者的赛点与会员权益。</DialogDescription>
      {busy && !quote && <p>正在试算…</p>}
      {quote && <>
        <p><strong>{quote.discounted_points}</strong> 赛点 {quote.discount_applied && <del>{quote.original_points} 赛点</del>}</p>
        {quote.remaining_quota_points != null && <p>成员剩余额度 {quote.remaining_quota_points} 赛点</p>}
        {!quote.can_submit && <p role='alert'>{quote.block_reason === 'MEMBER_QUOTA_EXCEEDED' ? '当前成员额度不足' : '当前报价不可提交'}</p>}
      </>}
      {changed && <p role='alert'>画布或节点编辑权已变化，请关闭后重新试算</p>}
      {error && <p role='alert'>{error}</p>}
      <div className='flex justify-end gap-2'>
        <button ref={cancel} type='button' disabled={busy} className='rounded px-3 py-2' onClick={() => void close()}>取消</button>
        {quote && <button type='button' disabled={busy || changed || !quote.can_submit} className='rounded bg-white/15 px-3 py-2 disabled:opacity-50'
          onClick={() => void submit()}>确认使用 {quote.discounted_points} 赛点</button>}
      </div>
    </DialogContent>
  </Dialog>
}
