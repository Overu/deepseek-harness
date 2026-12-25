import { describe, expect, it } from 'vitest'
import { buildVideoProcessTask } from '../src/collaboration/videoProcess/buildTask'
import { getDefaultParamsForModel } from '../src/collaboration/videoProcess/videoProcessModels'
import { planVideoProcessOutput } from '../src/collaboration/videoProcess/output'
import type { CanvasSnapshot } from '../src/collaboration/protocol'
import type { ModelCatalog } from '../src/collaboration/nativeMedia'

const source = { videoUrl: ' https://example.invalid/input.mp4 ', single: true }
const snapshot: CanvasSnapshot = {
  canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: '', collaborationMode: 'COLLAB',
  collaborationVersion: '8', writeProtocol: 'COLLAB', permissions: { canRead: true, canEdit: true, canExecute: true },
  graph: { nodes: [
    { id: 'group', type: 'group', position: { x: 100, y: 200 }, data: {} },
    { id: 'tool', type: 'videoProcessTool', parentId: 'group', position: { x: 5, y: 6 }, data: {} },
  ], edges: [] }, nodeRevisions: { group: '1', tool: '2' }, edgeRevisions: {},
}

describe('shared video processing', () => {
  it('builds the baseline editing operands from the selected video', () => {
    const params = getDefaultParamsForModel('async_video_editing_create', 'seedance-2.5', ' 修改画面 ')
    expect(buildVideoProcessTask('tool', source, params)).toEqual({ type: 'VIDEO_PROCESS', nodeId: 'tool', data: {
      algorithmTaskType: 'async_video_editing_create', modelId: 'seedance-2.5', videoUrlList: ['https://example.invalid/input.mp4'],
      prompt: '修改画面', videoParams: { aspect_ratio: 'adaptive', duration: -1, resolution: '720p' },
    } })
  })

  it('enforces HappyWan input and saved-parameter requirements before quoting', () => {
    const params = getDefaultParamsForModel('async_video_extension_create', 'happywan', '')
    const task = buildVideoProcessTask('tool', source, params)
    expect(task.data.videoParams).toEqual({ aspect_ratio: 'adaptive', duration: 5, resolution: '720P', output_format: 'mp4', watermark: false, enable_audio: true })
    expect(() => buildVideoProcessTask('tool', { ...source, single: false }, params)).toThrow('只连接一个')
    expect(() => buildVideoProcessTask('tool', source, { ...params, duration: '5' })).toThrow('时长')
    expect(() => buildVideoProcessTask('tool', source, { ...params, modelId: 'happywan-unknown' })).toThrow('模型')
    expect(() => buildVideoProcessTask('tool', source, { ...params, algorithmTaskType: 'unknown' })).toThrow('模式')
  })

  it('rejects missing video, missing required prompt, and malformed reference lists', () => {
    const params = getDefaultParamsForModel('async_video_editing_create', 'Kling-4.0', '')
    expect(() => buildVideoProcessTask('tool', { videoUrl: '', single: true }, params)).toThrow('连接视频')
    expect(() => buildVideoProcessTask('tool', source, params)).toThrow('提示词')
    expect(() => buildVideoProcessTask('tool', source, { ...params, prompt: '编辑', imageUrlList: [null] })).toThrow('参考图')
  })

  it('creates a tool-owned video output and a baseline video connection outside its parent group', () => {
    const result = planVideoProcessOutput(snapshot, 'tool', 'output', 'edge', { modelsMap: {}, modelNodePermission: null } as ModelCatalog)
    expect(result.ids).toEqual(['output'])
    expect(result.operations).toEqual([
      expect.objectContaining({ type: 'createNode', nodeId: 'output', nodeType: 'video', position: { x: 955, y: 206 },
        data: expect.objectContaining({ type: 'tool', value: '' }) }),
      expect.objectContaining({ type: 'createEdge', edgeId: 'edge', sourceNodeId: 'tool', targetNodeId: 'output', sourceHandle: 'video_source', targetHandle: 'video_target' }),
    ])
    const output = result.operations[0]
    if (output.type !== 'createNode') throw new Error('expected create node')
    expect(output.data).not.toHaveProperty('taskInfo')
    expect(() => planVideoProcessOutput(snapshot, 'tool', 'group', 'edge', { modelsMap: {}, modelNodePermission: null } as ModelCatalog)).toThrow()
  })
})
