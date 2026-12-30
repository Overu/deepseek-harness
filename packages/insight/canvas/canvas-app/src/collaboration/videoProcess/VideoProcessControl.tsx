import { useEffect, useRef, useState } from 'react'
import { collaborationMessage } from '../error-message'
import type { MediaInputItem } from '@/components/canvasFlow/utils/util'
import { CollaborationError, type JsonObject } from '../protocol'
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

/** Render the shared video controls and submit against the displayed quote. */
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
  const [price, setPrice] = useState<{ key: string; quote: VideoProcessQuote }>()
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const current = useRef({ flush, open })
  current.current = { flush, open }
  const sending = useRef(false)
  const live = useRef(true)
  const key = JSON.stringify([nodeId, params, videoUrl, mediaInputs, status, disabled])
  const currentKey = useRef(key)
  currentKey.current = key
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  useEffect(() => {
    let active = true
    setPrice(undefined)
    setError('')
    if (disabled || !videoUrl || status === 'running') {
      setLoading(false)
      return
    }
    setLoading(true)
    const timer = setTimeout(() => {
      void (async () => {
        let session: VideoProcessSession | undefined
        try {
          await current.current.flush()
          if (!active || currentKey.current !== key) return
          session = await current.current.open()
          if (!active || currentKey.current !== key) return
          const quote = await session.quote()
          const state = session.getState()
          if (!active || currentKey.current !== key) return
          if (!state.active || !state.canExecute || state.version !== quote.canvas_version)
            throw new CollaborationError('VERSION_CONFLICT', '画布或编辑权已变化，请重新试算')
          setPrice({ key, quote })
        } catch (failure) {
          if (active && currentKey.current === key) setError(collaborationMessage(failure))
        } finally {
          if (session) await session.close().catch(session.reportError)
          if (active && currentKey.current === key) setLoading(false)
        }
      })()
    }, 250)
    return () => { active = false; clearTimeout(timer) }
  }, [key, disabled, videoUrl, status])

  const displayed = price?.key === key ? price.quote : undefined
  const begin = async () => {
    if (sending.current || disabled || !displayed?.can_submit) return
    sending.current = true
    setBusy(true); setError('')
    let session: VideoProcessSession | undefined
    try {
      await current.current.flush()
      if (!live.current || currentKey.current !== key) throw new CollaborationError('VERSION_CONFLICT', '画布参数已变化，请重新试算')
      session = await current.current.open()
      const quote = await session.quote()
      const state = session.getState()
      if (!live.current || currentKey.current !== key || !state.active || !state.canExecute ||
          state.version !== displayed.canvas_version || quote.canvas_version !== displayed.canvas_version ||
          quote.billing_account_id !== displayed.billing_account_id || quote.pricing_version !== displayed.pricing_version ||
          quote.discounted_points !== displayed.discounted_points || !quote.can_submit)
        throw new CollaborationError('VERSION_CONFLICT', '画布或报价已变化，请重新试算')
      await session.submit(quote)
      if (live.current) setPrice(undefined)
    } catch (failure) {
      if (live.current) {
        setPrice(undefined)
        setError(collaborationMessage(failure))
      }
    } finally {
      if (session) await session.close().catch(session.reportError)
      sending.current = false
      if (live.current) setBusy(false)
    }
  }
  const reason = displayed && !displayed.can_submit
    ? blockText[displayed.block_reason ?? ''] ?? '当前报价不可提交，请重新试算'
    : error || undefined
  return (
    <ToolModal id={nodeId} radius='large'>
      <fieldset disabled={disabled || busy} inert={disabled || busy}>
        <VideoProcessPromptModel status={status} isExcute={status === 'running' || busy} videoUrl={videoUrl} mediaInputs={mediaInputs}
          data={{ params }} onParamsChange={change} onChangePrompt={prompt => change({ prompt })}
          onSend={() => void begin()} caculatePoint={displayed?.discounted_points ?? 0} pointLoading={loading}
          collaborationPrice={!displayed && !loading ? <span aria-label='暂无报价'>—</span> : undefined}
          allowSend={!disabled && !!videoUrl && !loading && displayed?.can_submit === true} disabledReason={reason} />
      </fieldset>
    </ToolModal>
  )
}
