import { useSharedToolQuote } from '../useSharedToolQuote'
import type { MediaInputItem } from '@/components/canvasFlow/utils/util'
import type { JsonObject } from '../protocol'
import type { ToolQuote } from '../toolRuns'
import VideoProcessPromptModel from '@/components/canvasFlow/customNode/tool/videoProcess/VideoProcessPromptModel'
import ToolModal from '@/components/canvasFlow/components/promptControl/ToolModal'
import { DEFAULT_MODE, isHappyWanModel, resolveVideoProcessModelId, type VideoProcessMode } from './videoProcessModels'

const blockText: Record<string, string> = {
  MISSING_PROMPT: '请输入提示词后生成',
  MEMBER_QUOTA_EXCEEDED: '当前成员额度不足，请联系拥有者调整',
  INSUFFICIENT_BALANCE: '画布拥有者的赛点余额不足',
}

/** The shared billing service quotes video processing and native tools alike. */
export type VideoProcessQuote = ToolQuote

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
export function VideoProcessControl({ nodeId, params, videoUrl, mediaInputs, status, disabled, canExecute, single, change, flush, open }: {
  nodeId: string
  params: Record<string, unknown>
  videoUrl: string
  mediaInputs: MediaInputItem[]
  status: string
  disabled?: boolean
  canExecute: boolean
  single: boolean
  change(patch: Record<string, unknown>): void
  flush(): Promise<void>
  open(): Promise<VideoProcessSession>
}) {
  const mode = (params.algorithmTaskType as VideoProcessMode) || DEFAULT_MODE
  const happyWan = isHappyWanModel(resolveVideoProcessModelId(mode, params.modelId))
  let inputError: string | undefined
  if (!videoUrl.trim()) inputError = '请连接视频节点'
  else if (happyWan && !single) inputError = '请只连接一个有效的原视频'
  const canQuote = !disabled && canExecute && !inputError && status !== 'running'
  const key = JSON.stringify([nodeId, params, videoUrl, mediaInputs, status, disabled, canExecute, single])
  const { displayed, loading, busy, error, submit, retry } = useSharedToolQuote({ quoteKey: key, enabled: canQuote, prepare: flush, open })
  const reason = inputError || (displayed && !displayed.can_submit
    ? blockText[displayed.block_reason ?? ''] ?? '当前报价不可提交，请重新试算'
    : error || undefined)
  const retryPrice = error && canQuote && !loading && !busy
    ? <button type='button' className='text-xs underline' onClick={(event) => { event.stopPropagation(); retry() }}>重新试算</button>
    : <span aria-label='暂无报价'>—</span>
  return (
    <ToolModal id={nodeId} radius='large'>
      <fieldset disabled={disabled || busy} inert={disabled || busy}>
        <VideoProcessPromptModel status={status} isExcute={status === 'running' || busy} videoUrl={videoUrl} mediaInputs={mediaInputs}
          data={{ params }} onParamsChange={change} onChangePrompt={prompt => change({ prompt })}
          onSend={() => void submit()} caculatePoint={displayed?.discounted_points ?? 0} pointLoading={loading}
          collaborationPrice={!displayed && !loading ? retryPrice : undefined}
          allowSend={canQuote && !loading && displayed?.can_submit === true} disabledReason={reason} />
      </fieldset>
    </ToolModal>
  )
}
