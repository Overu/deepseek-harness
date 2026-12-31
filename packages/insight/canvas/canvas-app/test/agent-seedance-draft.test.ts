// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { prepareDraftCreateRequest } from '../legacy/src/lib/seedanceDraft'
import type { WorkFlowExcute } from '../legacy/src/api/workflow'
import util from '../legacy/src/components/canvasFlow/utils/util'
import { formalChoices, type SharedSeedanceDraft } from '../src/collaboration/seedanceFormal'
const modes = [{ value: 'text_to_video', params: [{ value: 'seed', taskType: 'async_video_draft_create' }] }]
const payload: WorkFlowExcute = { canvasId: '1', executeStrategy: 'single', runningNodeIds: ['a'], workflowData: { edges: [], nodes: [
  { id: 'a', type: 'video', position: { x: 0, y: 0 }, data: { params: { model: 'seed', modelType: 'text_to_video' } } },
  { id: 'b', type: 'video', position: { x: 10, y: 0 }, data: { params: { model: 'seed', modelType: 'text_to_video' } } },
] } }
it('converts only the selected draft model in the request and preserves the saved graph', () => {
  vi.spyOn(Date, 'now').mockReturnValueOnce(100)
  const result = prepareDraftCreateRequest(payload, modes)
  expect(result.workflowData.nodes[0].data.params).toMatchObject({ model: 'seed', modelType: 'async_video_draft_create', draft_input_mode: 'text_to_video', draft_created_at: 100 })
  expect(result.workflowData.nodes[1]).toEqual(payload.workflowData.nodes[1])
  expect(payload.workflowData.nodes[0].data.params).toEqual({ model: 'seed', modelType: 'text_to_video' })
  vi.restoreAllMocks()
})
it('keeps formal and legacy formal executions unchanged', () => {
  for (const marker of [{ draft_task_id: 'old' }, { seedanceDraftSource: { nodeId: 'source', resultUrl: 'url' } }]) {
    const request = structuredClone(payload)
    request.workflowData.nodes[0].data.params = { model: 'seed', modelType: 'text_to_video', ...marker }
    expect(prepareDraftCreateRequest(request, modes)).toBe(request)
  }
})
it('keeps model task type and formal resolutions from the server catalog', () => {
  const maps = util.transformModelMap({ video: { text_to_video: { name: '文生视频', models: { seed: {
    model_name: 'Seedance', task_type: 'async_video_draft_create', senoir_parameters: {}, parameters: {
      resolution: { label: '分辨率', type: 'choices', choices: [{ value: '480p', label: '480P' }], formal_choices: [{ value: '1080p', label: '1080P' }] },
    },
  } } } } })
  expect(maps.video[0].params[0].taskType).toBe('async_video_draft_create')
  const draft: SharedSeedanceDraft = { resultUrl: 'url', expiresAt: 100, model: 'seed', inputMode: 'text_to_video' }
  expect(formalChoices({ modelsMap: maps, modelNodePermission: null }, draft)).toEqual([{ value: '1080p', label: '1080P' }])
})
