import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { collaborationMessage } from '../error-message'
import type { MediaInputItem } from '@/components/canvasFlow/utils/util'
import type { JsonObject } from '../protocol'
import VideoProcessPromptModel from '@/components/canvasFlow/customNode/tool/videoProcess/VideoProcessPromptModel'
import ToolModal from '@/components/canvasFlow/components/promptControl/ToolModal'

const blockText: Record<string, string> = {
  MISSING_PROMPT: '请输入提示词后生成',
  MEMBER_QUOTA_EXCEEDED: '当前成员额度不足，请联系拥有者调整',
  INSUFFICIENT_BALANCE: '画布拥有者的赛点余额不足',
}

export interface VideoProcessQuote {
  canvas_version: string
  discounted_points: number
  original_points: number
  discount_applied: boolean
  can_submit: boolean
  block_reason: string | null
  remaining_quota_points?: number | null
  pricing_version: string
  billing_account_id: string | null
  tool_type: string
  node_id: string
}

export interface VideoProcessState {
  active: boolean
  canEdit: boolean
  canExecute: boolean
  version: string
  params: JsonObject
  videoUrl: string
  mediaInputs?: MediaInputItem[]
  single: boolean
  status?: string
}

/** Owned by the resident canvas. Each method verifies the session and node lease. */
export interface VideoProcessSession {
  recordActivity(): void
  getState(): VideoProcessState
  subscribe(listener: () => void): () => void
  save(params: JsonObject): Promise<void>
  quote(): Promise<VideoProcessQuote>
  submit(quote: VideoProcessQuote): Promise<void>
  refresh(): Promise<void>
  close(): Promise<void>
  reportError(error: unknown): void
}

/** Render the baseline editor and bind confirmation to the current shared lease. */
export function VideoProcessControl({ nodeId, params, videoUrl, mediaInputs, status, disabled, change, flush, open }: {
  nodeId: string
  params: Record<string, unknown>
  videoUrl: string
  mediaInputs: MediaInputItem[]
  status: string
  disabled?: boolean
  change(patch: Record<string, unknown>): void
  flush(): Promise<void>
  open(): Promise<VideoProcessSession>
}) {
  const [session, setSession] = useState<VideoProcessSession>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const opening = useRef(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  const begin = async () => {
    if (opening.current || disabled || session) return
    opening.current = true
    setBusy(true); setError('')
    try {
      // The baseline panel flushes its prompt before sending; wait for that exact edit to commit.
      await flush()
      const next = await open()
      if (live.current) setSession(next)
      else await next.close().catch(failure => next.reportError(failure))
    } catch (failure) { if (live.current) setError(collaborationMessage(failure)) }
    finally { opening.current = false; if (live.current) setBusy(false) }
  }
  return <>
    <ToolModal id={nodeId} radius='large'>
      <fieldset disabled={disabled || busy || !!session} inert={disabled || busy || !!session}>
        <VideoProcessPromptModel status={status} isExcute={status === 'running'} videoUrl={videoUrl} mediaInputs={mediaInputs}
          data={{ params }} onParamsChange={change} onChangePrompt={prompt => change({ prompt })}
          onSend={() => void begin()} caculatePoint={0} quoteBeforeSend allowSend={!disabled && !!videoUrl} />
      </fieldset>
    </ToolModal>
    {error && <span role='alert'>{error}</span>}
    {session && <QuoteDialog session={session} onClosed={() => setSession(undefined)} />}
  </>
}

function QuoteDialog({ session, onClosed }: { session: VideoProcessSession; onClosed(): void }) {
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState)
  const [quote, setQuote] = useState<VideoProcessQuote>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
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
      queueMicrotask(() => {
        if (!live.current && !closed.current && !inFlight.current) void session.close().catch(session.reportError)
      })
    }
  }, [session])
  const valid = state.active && state.canEdit && state.canExecute && !!quote && state.version === quote.canvas_version
  const close = async () => {
    if (inFlight.current) return
    inFlight.current = true; closed.current = true
    try { await session.close() } catch (failure) { session.reportError(failure) }
    if (live.current) onClosed()
  }
  const submit = async () => {
    if (!quote || !valid || !quote.can_submit || inFlight.current) return
    inFlight.current = true; setBusy(true); setError('')
    try {
      await session.submit(quote)
      inFlight.current = false
      await close()
    } catch (failure) {
      if (live.current) { setError(collaborationMessage(failure)); setQuote(undefined) }
    } finally {
      inFlight.current = false
      if (live.current) setBusy(false)
      else if (!closed.current) await session.close().catch(session.reportError)
    }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) void close() }}>
    <DialogContent onPointerDownCapture={session.recordActivity} onKeyDownCapture={session.recordActivity}
      onInputCapture={session.recordActivity} onWheelCapture={session.recordActivity}
      className='w-[calc(100%-2rem)] max-w-md'
      onOpenAutoFocus={(event) => { event.preventDefault(); cancel.current?.focus() }}>
      <DialogTitle>确认生成</DialogTitle>
      <DialogDescription>本次使用画布拥有者的赛点与会员权益。</DialogDescription>
      {busy && !quote && <p>正在试算…</p>}
      {quote && <div className='space-y-2'>
        <p>本次使用 <strong>{quote.discounted_points}</strong> 赛点
          {quote.discount_applied && <del> {quote.original_points} 赛点</del>}</p>
        {quote.remaining_quota_points != null && <p>成员剩余额度 {quote.remaining_quota_points} 赛点</p>}
        {!quote.can_submit && <p role='alert'>{blockText[quote.block_reason ?? ''] ?? '当前报价不可提交，请重新试算'}</p>}
        {!valid && <p role='alert'>画布或编辑权已变化，请重新试算</p>}
      </div>}
      {error && <p role='alert'>{error}</p>}
      <div className='flex justify-end gap-2'>
        <button ref={cancel} type='button' disabled={busy} className='rounded px-3 py-2 text-sm hover:bg-white/10 disabled:opacity-50'
          onClick={() => void close()}>取消</button>
        {quote && <button type='button' disabled={busy || !valid || !quote.can_submit}
          className='rounded bg-white/15 px-3 py-2 text-sm hover:bg-white/20 disabled:opacity-50'
          onClick={() => void submit()}>确认使用 {quote.discounted_points} 赛点</button>}
      </div>
    </DialogContent>
  </Dialog>
}
