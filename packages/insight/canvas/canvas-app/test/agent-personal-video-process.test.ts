import { describe, expect, it } from 'vitest'
import { buildVideoProcessTaskData } from '../legacy/src/components/canvasFlow/customNode/tool/videoProcess'

const source = { videoUrl: 'https://example.test/input.mp4', single: true, mediaInputs: [] }

describe('personal video processing request', () => {
  it('includes editing references and input URLs', () => {
    const result = buildVideoProcessTaskData('17', 'tool', source, {
      algorithmTaskType: 'async_video_editing_create', modelId: 'happywan', prompt: '编辑', resolution: '720P', duration: -1,
      imageUrlList: ['https://example.test/one.png'], audioUrlList: ['https://example.test/one.mp3'],
    }, 42)
    expect(result.error).toBeUndefined()
    expect(result.task).toMatchObject({ type: 'VIDEO_PROCESS', canvasId: '17', nodeId: 'tool', data: {
      modelId: 'happywan', videoUrlList: [source.videoUrl], prompt: '编辑', imageUrlList: ['https://example.test/one.png'],
      audioUrlList: ['https://example.test/one.mp3'], videoParams: { resolution: '720P', duration: -1 },
    } })
  })

  it('rejects a missing input and multiple HappyWan videos before quoting', () => {
    const params = { algorithmTaskType: 'async_video_editing_create', modelId: 'happywan', resolution: '720P', duration: -1 }
    expect(buildVideoProcessTaskData('17', 'tool', { ...source, videoUrl: '' }, params, 42).task).toBeNull()
    expect(buildVideoProcessTaskData('17', 'tool', { ...source, single: false }, params, 42).task).toBeNull()
  })
})
