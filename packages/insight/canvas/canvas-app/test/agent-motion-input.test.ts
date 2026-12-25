import { expect, it } from 'vitest'
import { buildCharacterInput, buildMotionInput } from '../src/collaboration/motionInput'
import type { CanvasSnapshot } from '../src/collaboration/protocol'

function snapshot(): CanvasSnapshot {
  return { graph: { nodes: [
    { id: 'img', type: 'image', position: { x: 0, y: 0 }, data: { value: 'https://example.test/image.png' } },
    { id: 'audio', type: 'audio', position: { x: 0, y: 0 }, data: { value: 'https://example.test/audio.mp3' } },
    { id: 'tool', type: 'imageLipSyncTool', position: { x: 0, y: 0 }, data: { params: { mode: 'multiple', modelId: 'omni_v15', resolution: '720p', prompt: '描述', audioStartSecond: 0, audioEndSecond: 5, selectedCharacterIndexes: [0] }, characterInfo: { status: 'success', imageUrl: 'https://example.test/image.png', maskUrls: ['https://example.test/mask.png'], bboxInfo: [[0, 0, 10, 10]] } } },
  ], edges: [{ id: 'i', source: 'img', target: 'tool', sourceHandle: 'image_source', targetHandle: 'image_target' }, { id: 'a', source: 'audio', target: 'tool', sourceHandle: 'audio_source', targetHandle: 'audio_target' }] }, nodeRevisions: {}, edgeRevisions: {} } as CanvasSnapshot
}
it('binds multiple-person recognition and generation to the connected picture and audio', () => {
  const canvas = snapshot()
  expect(() => buildCharacterInput(canvas, 'tool')).toThrow('清空已选人物')
  const params = canvas.graph.nodes[2].data.params as Record<string, unknown>
  params.selectedCharacterIndexes = []
  expect(buildCharacterInput(canvas, 'tool')).toEqual({ imageUrlList: ['https://example.test/image.png'] })
  params.selectedCharacterIndexes = [0]
  expect(buildMotionInput(canvas, 'tool')).toMatchObject({ mode: 'multiple', imageUrlList: ['https://example.test/image.png'], audioUrlList: ['https://example.test/audio.mp3'], audioParams: { clip: { startSecond: 0, endSecond: 5 } }, maskOrderedCrops: { index: [0], maskUrls: ['https://example.test/mask.png'] } })
  canvas.graph.nodes[0].data.value = 'https://example.test/replaced.png'
  expect(() => buildMotionInput(canvas, 'tool')).toThrow('重新识别')
})
it('rejects invalid audio range and indexes before requesting an estimate', () => {
  const canvas = snapshot(), params = canvas.graph.nodes[2].data.params as Record<string, unknown>
  params.audioEndSecond = 0
  expect(() => buildMotionInput(canvas, 'tool')).toThrow('音频范围')
  params.audioEndSecond = 5; params.selectedCharacterIndexes = [1]
  expect(() => buildMotionInput(canvas, 'tool')).toThrow('选择人物')
})
it('accepts single-person tasks without an identification result', () => {
  const canvas = snapshot(), node = canvas.graph.nodes[2]
  ;(node.data.params as Record<string, unknown>).mode = 'single'
  delete node.data.characterInfo
  expect(buildMotionInput(canvas, 'tool')).not.toHaveProperty('maskOrderedCrops')
  expect(() => buildCharacterInput(canvas, 'tool')).toThrow('多人')
})

it('uses the full source duration for an unset clip and rejects a stale end or empty prompt', () => {
  const canvas = snapshot(), params = canvas.graph.nodes[2].data.params as Record<string, unknown>
  params.audioEndSecond = 0
  expect(buildMotionInput(canvas, 'tool', 5)).toMatchObject({ audioParams: { clip: { startSecond: 0, endSecond: 5 } } })
  params.audioEndSecond = 8
  expect(() => buildMotionInput(canvas, 'tool', 5)).toThrow('音频范围')
  params.prompt = '  '
  expect(() => buildMotionInput(canvas, 'tool', 8)).toThrow('口型提示词')
})
