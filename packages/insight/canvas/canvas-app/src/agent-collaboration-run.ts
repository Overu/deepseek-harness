import { CanvasAgentError, type ErrorCode, type GenerationCounts } from '../../src/shared/canvas-agent-protocol'
import type { CanvasContext } from './canvas-context'
import { canRunAgentGeneration } from './agent-generation-policy'
import { getAgentGenerationCounts, validateAgentRunInputs } from './agent-node-policy'
import { verifyAgentAudioVoice } from './canvas-voices'

function fail(code: ErrorCode, message: string): never {
  throw Object.assign(new CanvasAgentError(code, message), { requestPhase: 'not_sent' })
}

/** Check current confirmed inputs whenever an Agent's collaborative submission can advance. */
export function checkCollaborativeRun(
  context: CanvasContext, version: string, targets: Array<{ nodeId: string; generation: GenerationCounts }>, signal?: AbortSignal,
) {
  if (signal?.aborted) fail('CANCELLED_BEFORE_DISPATCH', '调用已取消，尚未生成')
  context.guard.assertOperationActive()
  const state = context.store.getState()
  if (String(state.versionNumber) !== version) fail('VERSION_CONFLICT', '画布版本已变化，请重新读取')
  if (state.agentPersistenceIssue || state.versionConflict || context.barrier.isUncertain())
    fail('VERSION_CONFLICT', '画布保存或任务版本尚未确认')
  const stages = context.getInitialization()
  if ([stages.models, stages.modelPermission].some(stage => stage.status !== 'ready'))
    fail('CONFIGURATION_ERROR', '模型或权限配置尚未就绪')
  return targets.map(({ nodeId, generation }) => {
    const node = state.nodes.find(item => item.id === nodeId)
    if (!node) fail('NODE_NOT_FOUND', '目标节点不存在')
    if (!canRunAgentGeneration(node)) fail('UNSUPPORTED_NODE', '当前节点不支持普通生成')
    if ((node.data.taskInfo as { status?: string } | undefined)?.status === 'running') fail('NODE_BUSY', '目标节点正在生成')
    validateAgentRunInputs(state, node)
    const count = getAgentGenerationCounts(state, node)
    if (!count || (['images', 'videos', 'audios', 'texts'] as const).some(key => (count[key] ?? 0) !== (generation[key] ?? 0)))
      fail('COUNT_CHANGED', '生成参数或数量已变化，请重新预检')
    return node
  })
}

/** Verify audio access before tracker registration, then recheck all targets at the same version. */
export async function validateCollaborativeRun(
  context: CanvasContext, version: string, targets: Array<{ nodeId: string; generation: GenerationCounts }>, signal?: AbortSignal,
) {
  const nodes = checkCollaborativeRun(context, version, targets, signal)
  for (const node of nodes) {
    context.runs.assertNodeAvailable(node.id)
    if (node.type === 'audio') await verifyAgentAudioVoice(context, context.store.getState(), node, signal)
  }
  return checkCollaborativeRun(context, version, targets, signal)
}
