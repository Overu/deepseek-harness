import { useMemo } from 'react'
import type { MediaInputItem } from '@/components/canvasFlow/utils/util'
import InputParams from '@/components/canvasFlow/components/promptControl/InputParams'
import CombinedParamSelection from '@/components/canvasFlow/components/promptControl/CombinedParamSelection'
import Selection from '@/components/canvasFlow/components/promptControl/Selection'
import { Textarea } from '@/components/ui/textarea'
import type { Json, JsonObject } from '../protocol'
import {
  DEFAULT_MODE, HAPPY_WAN_DURATION_OPTIONS, VIDEO_PROCESS_MODES, buildCombinedSections,
  getDefaultParamsForModel, getModelConfig, getModelsByMode, isHappyWanModel,
  resolveVideoProcessModelId, resolveVideoProcessResolution, type VideoProcessMode,
} from './videoProcessModels'

/** Baseline video-processing parameters controlled by the current node edit. */
export function VideoProcessEditor({ params, mediaInputs, disabled, onChange }: {
  params: JsonObject
  mediaInputs?: MediaInputItem[]
  disabled?: boolean
  onChange(params: JsonObject): void
}) {
  const invalidMode = isHappyWanModel(params.modelId) && !VIDEO_PROCESS_MODES.some(option => option.value === params.algorithmTaskType)
  const mode = invalidMode ? DEFAULT_MODE : (params.algorithmTaskType as VideoProcessMode) || DEFAULT_MODE
  const modelId = resolveVideoProcessModelId(mode, params.modelId)
  const model = getModelConfig(modelId)
  const happyWan = isHappyWanModel(modelId)
  const resolution = String(resolveVideoProcessResolution(modelId, params.resolution) || (happyWan ? '' : '720p'))
  const sections = useMemo(
    () => model ? buildCombinedSections(mode, model, resolution, params.duration) : [],
    [mode, model, resolution, params.duration])
  const duration = sections.find(section => section.key === 'duration')
  const otherSections = sections.filter(section => section.key !== 'duration')
  const modeOptions = VIDEO_PROCESS_MODES.map(option => ({ value: option.value, label: option.label }))
  const modelOptions = getModelsByMode(mode).map(option => ({ value: option.modelId, label: option.label }))
  const patch = (value: Record<string, Json>) => onChange({ ...params, ...value })
  const prompt = typeof params.prompt === 'string' ? params.prompt : ''
  return <fieldset disabled={disabled} className='min-w-0 space-y-3 disabled:opacity-50'>
    {mediaInputs?.length ? <InputParams textMap={[]} imageMap={[]} mediaMap={mediaInputs} /> : null}
    <label className='flex flex-col gap-2 text-sm'>视频处理提示词
      <Textarea value={prompt} onKeyDown={event => event.stopPropagation()} onChange={event => patch({ prompt: event.target.value })}
        rows={4} placeholder='请输入提示词，描述要延长或编辑的画面' />
    </label>
    <div className='flex flex-wrap items-center gap-1'>
      <Selection options={modeOptions} label={invalidMode ? '请重新选择模式' : '模式'} value={invalidMode ? undefined : mode}
        onChange={(value) => {
          const next = value as VideoProcessMode
          const models = getModelsByMode(next)
          const nextModel = models.some(item => item.modelId === modelId) ? modelId : models[0]?.modelId
          if (nextModel) patch(getDefaultParamsForModel(next, nextModel, prompt))
        }} />
      <Selection options={modelOptions} label={modelId ? '模型' : '请重新选择模型'} value={modelId}
        onChange={value => patch(getDefaultParamsForModel(mode, String(value), prompt))} />
      {happyWan && mode === 'async_video_extension_create' && !sections.some(section => section.key === 'duration') &&
        <Selection options={HAPPY_WAN_DURATION_OPTIONS} label='请重新选择时长' value={undefined} onChange={value => patch({ duration: value })} />}
      {otherSections.length > 0 && <CombinedParamSelection sections={otherSections}
        onChange={(key, value) => patch({ [key === 'aspect_ratio' ? 'aspectRatio' : key]: value })} />}
      {duration && <Selection options={duration.options} label={duration.label} value={duration.value}
        onChange={value => patch({ duration: value })} />}
    </div>
  </fieldset>
}
