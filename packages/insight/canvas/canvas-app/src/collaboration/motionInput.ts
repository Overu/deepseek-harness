import util from '@/components/canvasFlow/utils/util'
import { getDefaultModelId, getModelConfig as poseModel, modelHasResolution } from '@/components/canvasFlow/customNode/tool/poseTransfer/poseTransferModels'
import { getModelConfig as lipModel, getModelsForMode } from '@/components/canvasFlow/customNode/tool/imageLipSync/imageLipSyncModels'
import { validateCanvasMaterialUrl } from './nativeMedia'
import { CollaborationError, type CanvasSnapshot, type JsonObject } from './protocol'

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const invalid = (message: string): never => { throw new CollaborationError('INVALID_ARGUMENT', message) }

/** Read metadata only for generation. Recognition has no audio or video prerequisite. */
export async function motionDuration(snapshot: CanvasSnapshot, id: string): Promise<number | undefined> {
  const tool = snapshot.graph.nodes.find(node => node.id === id)
  const { audios, videos } = util.getSourceMap(snapshot.graph.nodes, snapshot.graph.edges, id)
  const audio = tool?.type === 'imageLipSyncTool'
  const url = audio ? audios[0]?.value : videos[0]?.value
  if (typeof url !== 'string' || !url) return undefined
  validateCanvasMaterialUrl(url)
  const duration = audio
    ? await (await import('@/components/canvasFlow/components/toolControl/AudioClip')).getAudioDuration(url).catch(() => null)
    : await (await import('@/utils/mediaDuration')).getVideoDurationFromUrl(url)
  if (!duration || !Number.isFinite(duration) || duration <= 0) return invalid('无法读取输入素材时长，请检查素材后重试')
  return duration
}

/** Build a motion task from the confirmed graph and its saved native parameters. */
export function buildMotionInput(snapshot: CanvasSnapshot, id: string, duration?: number): JsonObject {
  const node = snapshot.graph.nodes.find(item => item.id === id)
  if (!node || !['poseTransVideoTool', 'imageLipSyncTool'].includes(node.type)) return invalid('工具节点不存在')
  const { images, videos, audios } = util.getSourceMap(snapshot.graph.nodes, snapshot.graph.edges, id)
  const image = images[0]?.value
  if (typeof image !== 'string' || !image) return invalid('请连接输入图片')
  validateCanvasMaterialUrl(image)
  const p = object(node.data.params) ? node.data.params : {}
  if (node.type === 'poseTransVideoTool') {
    const video = videos[0]?.value
    if (typeof video !== 'string' || !video) return invalid('请连接输入视频')
    validateCanvasMaterialUrl(video)
    const modelId = typeof p.modelId === 'string' && p.modelId ? p.modelId : getDefaultModelId()
    const config = poseModel(modelId)
    if (!config) return invalid('请选择有效的姿势迁移模型')
    if (duration != null && (duration < config.videoLengthLimit.min || duration > config.videoLengthLimit.max))
      return invalid('输入视频时长超出模型支持的范围')
    const aspectRatio = p.aspect_ratio || config.defaultAspectRatio || '16:9'
    if (typeof aspectRatio !== 'string' || !config.aspectRatioChoices.some(option => option.value === aspectRatio))
      return invalid('请选择有效的视频比例')
    const videoParams: JsonObject = { aspectRatio, personReplacement: Boolean(p.personReplacement) }
    if (modelHasResolution(modelId)) {
      const resolution = p.resolution || config.defaultResolution
      if (typeof resolution !== 'string' || !config.resolutionChoices.some(option => option.value === resolution))
        return invalid('请选择有效的视频分辨率')
      videoParams.resolution = resolution
    }
    return { modelId, prompt: typeof p.prompt === 'string' ? p.prompt.trim() : '', imageUrlList: [image], videoUrlList: [video], videoParams }
  }
  const audio = audios[0]?.value
  if (typeof audio !== 'string' || !audio) return invalid('请连接输入音频')
  validateCanvasMaterialUrl(audio)
  if (p.mode != null && p.mode !== 'single' && p.mode !== 'multiple') return invalid('口型模式不受支持')
  const mode = p.mode === 'multiple' ? 'multiple' : 'single'
  const modelId = typeof p.modelId === 'string' ? p.modelId : ''
  const config = lipModel(modelId)
  const resolution = typeof p.resolution === 'string' && p.resolution ? p.resolution : '720p'
  const start = p.audioStartSecond ?? 0
  const end = p.audioEndSecond == null || p.audioEndSecond === 0 ? duration : p.audioEndSecond
  if (
    !config ||
    !getModelsForMode(mode).some(item => item.modelId === modelId) ||
    !config.resolutionChoices.some(item => item.value === resolution) ||
    typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || (duration != null && end > duration) || Math.round(end - start) < 1)
    return invalid('请选择有效的模型、分辨率和音频范围')
  const limit = config.audioLengthLimit[resolution]
  if (limit && (end - start < limit.min || end - start > limit.max)) return invalid('音频范围超出模型支持的时长')
  const prompt = typeof p.prompt === 'string' ? p.prompt : ''
  if (!prompt.trim()) return invalid('请输入口型提示词')
  if (prompt.length > config.maxPrompt) return invalid('口型提示词过长')
  const data: JsonObject = {
    mode,
    modelId,
    prompt,
    imageUrlList: [image],
    audioUrlList: [audio],
    videoParams: { resolution },
    audioParams: { clip: { startSecond: start, endSecond: end } },
  }
  if (mode === 'multiple') {
    const info = node.data.characterInfo, indexes = p.selectedCharacterIndexes
    const masks = object(info) && Array.isArray(info.maskUrls) ? info.maskUrls : []
    if (!object(info) || info.status !== 'success' || info.imageUrl !== image || !Array.isArray(info.maskUrls) || !info.maskUrls.length ||
      !Array.isArray(info.bboxInfo) || info.maskUrls.length !== info.bboxInfo.length || !info.maskUrls.every(url => typeof url === 'string') ||
      !Array.isArray(indexes) || !indexes.length || !indexes.every(index => typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && index < masks.length) || new Set(indexes).size !== indexes.length)
      return invalid('请重新识别当前图片并选择人物')
    for (const url of info.maskUrls) validateCanvasMaterialUrl(url as string)
    data.maskOrderedCrops = { maskUrls: info.maskUrls as string[], index: indexes as number[] }
  }
  return data
}

/** Identify people in the confirmed image used by a multiple-person lip-sync node. */
export function buildCharacterInput(snapshot: CanvasSnapshot, id: string): JsonObject {
  const node = snapshot.graph.nodes.find(item => item.id === id && item.type === 'imageLipSyncTool')
  const params = node && object(node.data.params) ? node.data.params : {}
  if (!node || params.mode !== 'multiple') return invalid('请选择多人对口型模式')
  if (Array.isArray(params.selectedCharacterIndexes) && params.selectedCharacterIndexes.length)
    return invalid('请先清空已选人物，再重新识别')
  const image = util.getSourceMap(snapshot.graph.nodes, snapshot.graph.edges, id).images[0]?.value
  if (typeof image !== 'string' || !image) return invalid('请连接输入图片')
  validateCanvasMaterialUrl(image)
  return { imageUrlList: [image] }
}
