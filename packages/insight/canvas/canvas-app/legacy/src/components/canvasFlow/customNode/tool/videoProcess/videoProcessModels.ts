import type { CombinedSection } from '../../../components/promptControl/CombinedParamSelection'

/** 视频处理模式：编辑 / 延长。值即算法侧 create task_type，后端原样透传。 */
export type VideoProcessMode = 'async_video_editing_create' | 'async_video_extension_create'

export const VIDEO_PROCESS_MODES: Array<{ value: VideoProcessMode; label: string }> = [
  { value: 'async_video_editing_create', label: '视频编辑' },
  { value: 'async_video_extension_create', label: '视频延长' },
]

export const DEFAULT_MODE: VideoProcessMode = 'async_video_editing_create'
export const VIDEO_PROCESS_ASPECT_RATIO = 'adaptive'

export interface ParamChoice {
  value: string
  label: string
}

export interface VideoProcessModelConfig {
  modelId: string
  label: string
  /** 该模型可用于哪些模式 */
  modes: VideoProcessMode[]
  resolutionChoices: ParamChoice[]
  defaultResolution: string
  /** 时长（秒）范围。 */
  durationRange: { min: number; max: number }
  defaultDuration?: number
  requiresPrompt?: boolean
}

const SEEDANCE = 'seedance-2.5'
const WAN = 'wan3.0'
const KLING = 'Kling-4.0'
const HAPPY_WAN = 'happywan'
const HAPPY_WAN_PRIME = 'happywan-prime'
// 兼容旧画布保存的视频编辑节点。读取旧 ID 时映射为 Kling-4.0，避免节点回退到默认模型。
const LEGACY_KLING = 'Kling-4.0-Omni'

const EDIT = 'async_video_editing_create'
const EXTEND = 'async_video_extension_create'

const RESOLUTIONS: ParamChoice[] = [
  { value: '480p', label: '480P' },
  { value: '720p', label: '720P' },
  { value: '1080p', label: '1080P' },
]

const UPPER_RESOLUTIONS = RESOLUTIONS.map(({ value, label }) => ({ value: value.toUpperCase(), label }))
const HAPPY_WAN_DURATION = { min: 2, max: 45 }
export const HAPPY_WAN_OUTPUT = { outputFormat: 'mp4', watermark: false } as const

const happyWanConfig = (modelId: string, label: string): VideoProcessModelConfig => ({
  modelId,
  label,
  modes: [EDIT, EXTEND],
  resolutionChoices: UPPER_RESOLUTIONS,
  defaultResolution: '720P',
  durationRange: HAPPY_WAN_DURATION,
  defaultDuration: 5,
})

// 模式切换时优先使用清单中的首个可用模型，保留 Seedance 作为默认值。
const MODEL_DEFINITIONS: Record<string, VideoProcessModelConfig> = {
  [SEEDANCE]: {
    modelId: SEEDANCE,
    label: 'seedance2.5',
    modes: [EDIT, EXTEND],
    resolutionChoices: RESOLUTIONS,
    defaultResolution: '720p',
    durationRange: { min: 5, max: 30 },
  },
  [KLING]: {
    modelId: KLING,
    label: 'Kling 4.0',
    modes: [EDIT],
    resolutionChoices: RESOLUTIONS.filter(({ value }) => value === '720p' || value === '1080p'),
    defaultResolution: '720p',
    durationRange: { min: 3, max: 30 },
    defaultDuration: 5,
    requiresPrompt: true,
  },
  [WAN]: {
    modelId: WAN,
    label: 'wan3.0',
    modes: [EXTEND],
    // 算法文档：Wan 用大写分辨率 720P / 1080P；后端计费已统一转小写匹配。
    resolutionChoices: UPPER_RESOLUTIONS,
    defaultResolution: '720P',
    durationRange: { min: 5, max: 30 },
  },
  [HAPPY_WAN]: happyWanConfig(HAPPY_WAN, 'HappyWan'),
  [HAPPY_WAN_PRIME]: happyWanConfig(HAPPY_WAN_PRIME, 'HappyWan Prime'),
}

export const isHappyWanModel = (modelId: unknown): modelId is typeof HAPPY_WAN | typeof HAPPY_WAN_PRIME =>
  modelId === HAPPY_WAN || modelId === HAPPY_WAN_PRIME

const isInvalidHappyWanId = (modelId: unknown) => typeof modelId === 'string' && /happywan/i.test(modelId) && !isHappyWanModel(modelId)

export const getModelConfig = (modelId: string): VideoProcessModelConfig | undefined => MODEL_DEFINITIONS[modelId]

export const getModelsByMode = (mode: VideoProcessMode): VideoProcessModelConfig[] =>
  Object.values(MODEL_DEFINITIONS).filter(model => model.modes.includes(mode))

export const resolveVideoProcessModelId = (mode: VideoProcessMode, savedModelId: unknown): string => {
  // 历史别名、内部计费 ID 和不支持的操作都需要用户重选，不能借用默认模型报价。
  if (isInvalidHappyWanId(savedModelId)) return ''
  if (isHappyWanModel(savedModelId)) return savedModelId
  const models = getModelsByMode(mode)
  const modelId = mode === EDIT && savedModelId === LEGACY_KLING ? KLING : savedModelId
  return models.find(model => model.modelId === modelId)?.modelId ?? models[0]?.modelId ?? SEEDANCE
}

export const resolveVideoProcessResolution = (modelId: string, savedResolution: unknown) => {
  if (isHappyWanModel(modelId)) {
    const config = MODEL_DEFINITIONS[modelId]
    if (savedResolution === undefined) return config.defaultResolution
    const resolution = typeof savedResolution === 'string' ? savedResolution.toUpperCase() : ''
    return config.resolutionChoices.find(choice => choice.value === resolution)?.value
  }
  if (modelId !== KLING) return savedResolution

  const config = MODEL_DEFINITIONS[KLING]
  const resolution = typeof savedResolution === 'string' ? savedResolution.trim().toLowerCase() : ''
  return config.resolutionChoices.find(choice => choice.value === resolution)?.value ?? config.defaultResolution
}

const isHappyWanExtensionDuration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= HAPPY_WAN_DURATION.min && value <= HAPPY_WAN_DURATION.max

// 报价、提交前校验保存的原始时长，避免把字符串秒数静默转成合法值。
export const getHappyWanParamsError = (params: Record<string, unknown>): string | undefined => {
  const { modelId, algorithmTaskType, duration, resolution } = params
  if (isInvalidHappyWanId(modelId)) return '请重新选择视频处理模型'
  if (!isHappyWanModel(modelId)) return
  if (algorithmTaskType !== EDIT && algorithmTaskType !== EXTEND) return '请重新选择视频处理模式'
  if (algorithmTaskType === EDIT && duration !== -1) return '视频编辑应跟随原片时长，请重新切换模式或模型'
  if (algorithmTaskType === EXTEND && !isHappyWanExtensionDuration(duration)) return '请重新选择 2–45 秒的整数时长'
  if (!resolveVideoProcessResolution(modelId, resolution)) return '请重新选择分辨率'
}

export const getVideoProcessDuration = (mode: VideoProcessMode, modelId: string, value?: unknown): number => {
  if (mode === EDIT && (modelId === SEEDANCE || isHappyWanModel(modelId))) return -1

  const config = getModelConfig(modelId) || MODEL_DEFINITIONS[SEEDANCE]
  const { min, max } = config.durationRange
  const duration = !isHappyWanModel(modelId) && typeof value === 'string' ? Number(value) : value
  return typeof duration === 'number' && Number.isInteger(duration) && duration >= min && duration <= max ? duration : (config.defaultDuration ?? min)
}

/** 切换模式或模型时，返回一组合法的新参数（保持已有 prompt，其余按模型默认值重置）。 */
export const getDefaultParamsForModel = (mode: VideoProcessMode, modelId: string, prompt = '') => {
  const config = getModelConfig(modelId) || MODEL_DEFINITIONS[SEEDANCE]
  return {
    algorithmTaskType: mode,
    modelId,
    prompt,
    resolution: config.defaultResolution,
    duration: getVideoProcessDuration(mode, modelId),
    aspectRatio: VIDEO_PROCESS_ASPECT_RATIO,
  }
}

export const getDefaultNodeParams = () => getDefaultParamsForModel(DEFAULT_MODE, SEEDANCE)

const durationOptions = ({ min, max }: VideoProcessModelConfig['durationRange']) =>
  Array.from({ length: max - min + 1 }, (_, index) => ({ value: min + index, label: `${min + index}s` }))

export const HAPPY_WAN_DURATION_OPTIONS = durationOptions(HAPPY_WAN_DURATION)

export const buildCombinedSections = (
  mode: VideoProcessMode,
  config: VideoProcessModelConfig,
  resolution: string,
  duration: unknown,
): CombinedSection[] => {
  const resolutionOptions = config.resolutionChoices.map(c => ({ value: c.value, label: c.label }))
  if (mode === EXTEND && config.modelId === SEEDANCE) {
    resolutionOptions.push({ value: '4K', label: '4K' })
  }

  const sections: CombinedSection[] = [
    {
      key: 'resolution',
      label: '分辨率',
      value: resolution,
      options: resolutionOptions,
    },
    {
      key: 'aspect_ratio',
      label: '比例',
      value: VIDEO_PROCESS_ASPECT_RATIO,
      options: [{ value: VIDEO_PROCESS_ASPECT_RATIO, label: '自适应' }],
    },
  ]

  const happyWan = isHappyWanModel(config.modelId)
  const value = getVideoProcessDuration(mode, config.modelId, duration)
  // 历史时长非法时暂不挂载滑块，以免控件自动吸附并写回最小档位。
  if (mode === EXTEND && (!happyWan || isHappyWanExtensionDuration(duration))) {
    sections.push({
      key: 'duration',
      label: '时长',
      value,
      options: happyWan ? HAPPY_WAN_DURATION_OPTIONS : durationOptions(config.durationRange),
    })
  } else if (mode === EDIT && value !== -1) {
    const { min, max } = config.durationRange
    sections.push({
      key: 'duration',
      label: '时长(秒)',
      value,
      options: durationOptions({ min, max }),
    })
  }
  return sections
}
