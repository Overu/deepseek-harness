import { CollaborationError, type Json, type JsonObject } from '../protocol'
import {
  DEFAULT_MODE, HAPPY_WAN_OUTPUT, VIDEO_PROCESS_ASPECT_RATIO, getHappyWanParamsError,
  getModelConfig, getVideoProcessDuration, isHappyWanModel, resolveVideoProcessModelId,
  resolveVideoProcessResolution, VIDEO_PROCESS_MODES, type VideoProcessMode,
} from './videoProcessModels'

export interface VideoProcessInput {
  type: 'VIDEO_PROCESS'
  nodeId: string
  data: JsonObject
}

function references(value: unknown, limit: number): string[] | undefined {
  if (value == null) return
  if (!Array.isArray(value) || value.length > limit || value.some(url => typeof url !== 'string' || !url.trim()))
    throw new CollaborationError('INVALID_ARGUMENT', '请检查视频编辑的参考图和参考音频')
  return value
}

/**
 * Build the baseline video-processing operands from confirmed node parameters.
 * @param nodeId - The selected tool node.
 * @param source - The confirmed connected video and whether it is the only video input.
 * @param params - The saved parameters of the tool node.
 * @returns The request operands, before binding outputs and the canvas version.
 */
export function buildVideoProcessTask(
  nodeId: string,
  source: { videoUrl: string; single: boolean },
  params: Record<string, unknown>,
): VideoProcessInput {
  const algorithmTaskType = (params.algorithmTaskType as VideoProcessMode) || DEFAULT_MODE
  if (!VIDEO_PROCESS_MODES.some(option => option.value === algorithmTaskType))
    throw new CollaborationError('INVALID_ARGUMENT', '请重新选择视频处理模式')
  const modelId = resolveVideoProcessModelId(algorithmTaskType, params.modelId)
  const happyWan = isHappyWanModel(modelId)
  const editing = algorithmTaskType === 'async_video_editing_create'
  const error = getHappyWanParamsError(params)
  if (error) throw new CollaborationError('INVALID_ARGUMENT', error)
  if (!source.videoUrl.trim()) throw new CollaborationError('INVALID_ARGUMENT', '请连接视频节点')
  if (happyWan && !source.single) throw new CollaborationError('INVALID_ARGUMENT', '请只连接一个有效的原视频')
  const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : ''
  if (getModelConfig(modelId)?.requiresPrompt && !prompt) throw new CollaborationError('INVALID_ARGUMENT', '请输入视频编辑提示词')
  const imageUrlList = references(params.imageUrlList, 50)
  const audioUrlList = references(params.audioUrlList, 10)
  const resolution = resolveVideoProcessResolution(modelId, params.resolution)
  const videoParams: JsonObject = {
    aspect_ratio: VIDEO_PROCESS_ASPECT_RATIO,
    duration: getVideoProcessDuration(algorithmTaskType, modelId, params.duration),
  }
  if (typeof resolution === 'string' && resolution) videoParams.resolution = resolution
  if (happyWan)
    Object.assign(videoParams, {
      output_format: HAPPY_WAN_OUTPUT.outputFormat,
      watermark: HAPPY_WAN_OUTPUT.watermark,
      enable_audio: true,
    })
  const data: JsonObject = { algorithmTaskType, modelId, videoUrlList: [source.videoUrl.trim()], prompt, videoParams }
  if (!happyWan || editing) {
    if (imageUrlList?.length) data.imageUrlList = imageUrlList as Json[]
    if (audioUrlList?.length) data.audioUrlList = audioUrlList as Json[]
  }
  return { type: 'VIDEO_PROCESS', nodeId, data }
}
