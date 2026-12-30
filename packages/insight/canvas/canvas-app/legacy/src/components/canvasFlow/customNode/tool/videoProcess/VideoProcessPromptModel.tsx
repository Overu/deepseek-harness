import { memo, useCallback, useMemo, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Textarea } from '@/components/ui/textarea'
import InputParams from '../../../components/promptControl/InputParams'
import Selection from '../../../components/promptControl/Selection'
import CombinedParamSelection from '../../../components/promptControl/CombinedParamSelection'
import SendButton from '../../../components/promptControl/SendButton'
import hooks from '../../../hooks'
import type { MediaInputItem } from '../../../utils/util'
import { useAutoResizeHeight } from '@/hooks/useAutoResizeHeight'
import {
  DEFAULT_MODE,
  HAPPY_WAN_DURATION_OPTIONS,
  VIDEO_PROCESS_MODES,
  buildCombinedSections,
  getDefaultParamsForModel,
  getModelConfig,
  getModelsByMode,
  isHappyWanModel,
  resolveVideoProcessModelId,
  resolveVideoProcessResolution,
  type VideoProcessMode,
} from './videoProcessModels'

const { usePromptModelCommon } = hooks

interface VideoProcessPromptModelProps {
  status: string
  isExcute: boolean
  videoUrl: string
  mediaInputs: MediaInputItem[]
  data: { params?: Record<string, unknown> }
  onParamsChange: (patch: Record<string, unknown>) => void
  onChangePrompt: (value: string) => void
  onSend: () => void
  caculatePoint: number
  pointLoading?: boolean
  collaborationPrice?: ReactNode
  quoteBeforeSend?: boolean
  allowSend: boolean
  disabledReason?: string
}

const VideoProcessPromptModel = ({
  status,
  isExcute,
  videoUrl,
  mediaInputs,
  data,
  onParamsChange,
  onChangePrompt,
  onSend,
  caculatePoint,
  pointLoading = false,
  collaborationPrice,
  quoteBeforeSend = false,
  allowSend,
  disabledReason,
}: VideoProcessPromptModelProps) => {
  const params = data.params || {}
  const invalidMode = isHappyWanModel(params.modelId) && !VIDEO_PROCESS_MODES.some(option => option.value === params.algorithmTaskType)
  const mode = invalidMode ? DEFAULT_MODE : (params.algorithmTaskType as VideoProcessMode) || DEFAULT_MODE
  const modelId = resolveVideoProcessModelId(mode, params.modelId)
  const modelConfig = getModelConfig(modelId)
  const requiresPrompt = modelConfig?.requiresPrompt
  const happyWan = isHappyWanModel(modelId)
  const extending = mode === 'async_video_extension_create'
  const resolution = String(resolveVideoProcessResolution(modelId, params.resolution) || (happyWan ? '' : '720p'))
  const { duration } = params

  const {
    prompt,
    setPrompt,
    allowSend: allowPromptSend,
    debouncedUpdateValue,
    flushPrompt,
  } = usePromptModelCommon({
    nodePrompt: typeof params.prompt === 'string' ? params.prompt : '',
    status,
    hasExtraInputs: Boolean(videoUrl) && !requiresPrompt,
    onChangePrompt,
  })
  const editorRef = useAutoResizeHeight(prompt)
  const [combinedParamsKey, setCombinedParamsKey] = useState(0)
  const canSend = allowSend && (!requiresPrompt || allowPromptSend)
  const sendDisabledReason = disabledReason ?? (allowSend && requiresPrompt && !prompt.trim() ? '请输入 Kling 4.0 视频编辑提示词' : undefined)

  // 模式切换时，若当前模型不支持新模式，自动切到该模式默认模型。
  const modeOptions = useMemo(() => VIDEO_PROCESS_MODES.map(m => ({ value: m.value, label: m.label })), [])
  const modelOptions = useMemo(() => getModelsByMode(mode).map(m => ({ value: m.modelId, label: m.label })), [mode])

  const combinedSections = useMemo(
    () => (modelConfig ? buildCombinedSections(mode, modelConfig, resolution, duration) : []),
    [mode, modelConfig, resolution, duration],
  )
  const reselectDuration = happyWan && extending && !combinedSections.some(section => section.key === 'duration')
  const commitCombinedParams = useCallback(() => {
    // 滑块卸载时会提交待写入的时长，发送和切换参数前先同步关闭弹层。
    flushSync(() => setCombinedParamsKey(key => key + 1))
  }, [])

  const handleModeChange = useCallback(
    (value: string | number | boolean) => {
      const nextMode = value as VideoProcessMode
      const models = getModelsByMode(nextMode)
      const nextModel = models.some(m => m.modelId === modelId) ? modelId : models[0]?.modelId
      if (!nextModel) return
      commitCombinedParams()
      onParamsChange(getDefaultParamsForModel(nextMode, nextModel, prompt))
    },
    [modelId, prompt, commitCombinedParams, onParamsChange],
  )

  const handleModelChange = useCallback(
    (value: string | number | boolean) => {
      commitCombinedParams()
      onParamsChange(getDefaultParamsForModel(mode, String(value), prompt))
    },
    [mode, prompt, commitCombinedParams, onParamsChange],
  )

  const handleCombinedChange = useCallback(
    (key: string, value: string | number | boolean) => {
      onParamsChange({ [key === 'aspect_ratio' ? 'aspectRatio' : key]: value })
    },
    [onParamsChange],
  )

  return (
    <div className='grid w-max min-w-[672px] grid-cols-[minmax(0,1fr)] p-4' style={{ userSelect: 'none' }}>
      <InputParams textMap={[]} imageMap={[]} mediaMap={mediaInputs} />

      <div className='mb-2 min-w-0 [contain:inline-size]'>
        <Textarea
          ref={editorRef}
          value={prompt}
          preventWheelZoom
          onKeyDown={e => e.stopPropagation()}
          onBlur={flushPrompt}
          onChange={(e) => {
            setPrompt(e.target.value)
            debouncedUpdateValue(e.target.value)
          }}
          rows={4}
          placeholder='请输入提示词，描述要延长/编辑的画面...'
          className='nowheel [&::-webkit-scrollbar]:hidden px-0 resize-none border-none bg-transparent focus-visible:ring-0 focus-visible:ring-offset-0'
        />
      </div>

      <div className='flex items-center justify-between gap-2'>
        <div className='flex flex-wrap items-center gap-1 min-w-0'>
          <Selection options={modeOptions} label={invalidMode ? '请重新选择模式' : '模式'} value={invalidMode ? undefined : mode} onChange={handleModeChange} />
          <div className='w-px h-5 bg-white/25 mx-1' />
          <Selection options={modelOptions} label={modelId ? '模型' : '请重新选择模型'} value={modelId} onChange={handleModelChange} />
          {reselectDuration && (
            <Selection options={HAPPY_WAN_DURATION_OPTIONS} label='请重新选择时长' value={undefined} onChange={value => handleCombinedChange('duration', value)} />
          )}
          {combinedSections.length > 0 ? (
            <>
              <div className='w-px h-5 bg-white/25 mx-1' />
              <CombinedParamSelection key={combinedParamsKey} sections={combinedSections} onChange={handleCombinedChange} />
            </>
          ) : null}
        </div>
        <SendButton
          isExcute={isExcute}
          allowSend={canSend}
          caculatePoint={caculatePoint}
          pointLoading={pointLoading}
          collaborationPrice={collaborationPrice}
          quoteBeforeSend={quoteBeforeSend}
          onClick={() => {
            if (!isExcute && canSend) {
              commitCombinedParams()
              flushPrompt()
              onSend()
            }
          }}
          disabledReason={sendDisabledReason}
        />
      </div>
    </div>
  )
}

export default memo(VideoProcessPromptModel)
