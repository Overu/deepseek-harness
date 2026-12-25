import type { WorkFlowExcute } from '@/api/workflow'

type DraftMode = { value: string; params: Array<{ value: string; taskType?: string }> }
export const draftTaskType = 'async_video_draft_create'

/** Build the baseline request for a draft-capable video model without changing the saved graph. */
export function prepareDraftCreateRequest(request: WorkFlowExcute, modes: DraftMode[] | undefined): WorkFlowExcute {
  const nodes = request.workflowData.nodes.map(node => {
    const params = node.data.params as Record<string, unknown> | undefined
    if (node.type !== 'video' || !params || params.draft_task_id || params.seedanceDraftSource ||
        request.executeStrategy === 'single' && !request.runningNodeIds?.includes(node.id)) return node
    const model = modes?.find(mode => mode.value === params.modelType)?.params.find(item => item.value === params.model)
    if (model?.taskType !== draftTaskType) return node
    return { ...node, data: { ...node.data, params: { ...params, draft_input_mode: params.modelType, modelType: draftTaskType, draft_created_at: Date.now() } } }
  })
  return nodes.some((node, index) => node !== request.workflowData.nodes[index])
    ? { ...request, workflowData: { ...request.workflowData, nodes } } : request
}
