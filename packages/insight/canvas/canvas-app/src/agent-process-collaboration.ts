import type { CanvasContext } from './canvas-context'
import type { createCanvasRunTracker } from './canvas-run-tracker'
import type { GenerationCounts } from '../../src/shared/canvas-agent-protocol'
import type { ProcessInput, ProcessPlanReceipt, ProcessPartialReceipt, ProcessSubmittedReceipt } from '../../src/shared/canvas-process-protocol'
import type { CanvasSnapshot, EditOperation, SessionIdentity } from './collaboration/protocol'
import type { ModelCatalog } from './collaboration/nativeMedia'
import type { CanvasToolRuns } from './collaboration/toolRuns'

/** Resident Agent execution uses the same writer queue and execution reservations as the visible editor. */
export interface AgentProcessRuntime {
  snapshot(): CanvasSnapshot
  catalog(): ModelCatalog
  tracker: ReturnType<typeof createCanvasRunTracker>
  storage: Storage
  prefix: string
  active(): boolean
  notify(): void
  balance(): void
  recover(): Promise<void>
  requireRead(version: string, sessionId: string, ids: string[], check: () => void): void
  commit(operations: EditOperation[], version: string, sessionId: string, requestId: string, check: () => void): Promise<string>
  resolveGraph(commandId: string): Promise<'COMMITTED' | 'CANCELLED' | 'UNKNOWN'>
  execute<T>(ids: string[], version: string, sessionId: string, check: () => void,
    action: (identity: SessionIdentity, verify: () => void) => Promise<T>): Promise<T>
}

import { CanvasAgentError } from '../../src/shared/canvas-agent-protocol'
import { isGenerationCounts, sameGenerationCounts } from '../../src/shared/canvas-generation-counts'
import { PROCESS_DEFINITIONS } from '../../src/shared/canvas-process-protocol'
import { resolveProcessParameters, sourceOf } from './canvas-process-planning'
import { allCanvasItems } from './collaboration/graph'
import { absoluteNodePosition } from './collaboration/groupActions'
import { createBasicNode, createToolNode } from './collaboration/nativeMedia'
import { canonicalJson, CollaborationError, type JsonObject } from './collaboration/protocol'
import { toolFinished, type ToolInput, type ToolQuote, type ToolRecord } from './collaboration/toolRuns'

type RemoteProcess = Exclude<ProcessInput['kind'], 'auto_matting'>
interface ProcessPlan {
  input: ProcessInput
  params: Record<string, string | number>
  sourceUrl: string
  quote: ToolQuote
  receipt: ProcessPlanReceipt
  sessionId: string
  createdAt: number
}
interface ProcessBinding {
  requestId: string
  sourceNodeId: string
  nodeId: string
  outputNodeIds: string[]
  affectedNodeIds: string[]
  generation: GenerationCounts
  version: string
  commandId?: string
  graphCommandId?: string
}
const taskTypes: Record<RemoteProcess, string> = { image_upscale: 'IMAGE_UPSCALE', video_upscale: 'VIDEO_UPSCALE', image_layering: 'IMAGE_LAYERING' }
const object = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value)
const failure = (message: string) => new CanvasAgentError('RUN_REJECTED', message)
const changed = () => new CanvasAgentError('VERSION_CONFLICT', '画布、来源或处理报价已变化，请重新读取')
const unsupportedMatting = () => new CanvasAgentError('UNSUPPORTED_NODE', '协同画布的自动抠图尚未接入本地导出恢复，请在个人画布执行')
const isKnownType = (kind: ProcessInput['kind']): kind is RemoteProcess => kind !== 'auto_matting'

function task(plan: Pick<ProcessPlan, 'input' | 'params' | 'sourceUrl'>, nodeId: string, version: string, outputs?: string[]): ToolInput {
  const { input, params, sourceUrl } = plan
  if (!isKnownType(input.kind)) throw unsupportedMatting()
  const data: JsonObject = input.kind === 'video_upscale'
    ? { videoUrlList: [sourceUrl], videoParams: { resolution: params.resolution } }
    : { imageUrlList: [sourceUrl], ...(input.kind === 'image_layering' ? { modelId: params.model } : {}),
      imageParam: input.kind === 'image_layering' ? { numLayers: params.num_layers, resolution: params.resolution } : { resolution: params.resolution } }
  if (outputs) data.childNodeIds = outputs
  return { type: taskTypes[input.kind], nodeId, data, expectedCanvasVersion: version }
}

/** Build one atomic graph change with the IDs approved by the Host.
 * @param snapshot - The confirmed graph used for the approved process.
 * @param catalog - Current model configuration used to create native nodes.
 * @param plan - Frozen source, parameters and output IDs from preflight.
 * @returns The graph operations to submit before dispatching the tool task.
 */
export function planAgentProcessGraph(snapshot: CanvasSnapshot, catalog: ModelCatalog, plan: ProcessPlan): EditOperation[] {
  const { input, receipt, params, sourceUrl } = plan
  if (!isKnownType(input.kind)) throw unsupportedMatting()
  const definition = PROCESS_DEFINITIONS[input.kind]
  const source = snapshot.graph.nodes.find(node => node.id === input.sourceNodeId && node.type === definition.input)
  if (!source || source.editable === false) throw changed()
  const location = absoluteNodePosition(source, (id) => {
    const node = allCanvasItems(snapshot.graph).nodes.find(item => item.id === id)
    if (!node) throw changed()
    return node
  })
  const staged = structuredClone(snapshot)
  const operations: EditOperation[] = [{ type: 'patchNode', nodeId: source.id, nodeRevision: snapshot.nodeRevisions[source.id], patch: {}, removePaths: [] }]
  const stage = (operation: EditOperation) => {
    if (operation.type !== 'createNode') throw changed()
    staged.graph.nodes.push({ id: operation.nodeId, type: operation.nodeType, position: operation.position, data: operation.data })
    operations.push(operation)
    return operation
  }
  const media = (id: string, position: { x: number; y: number }, url?: string) => {
    const operation = createBasicNode(staged, { type: 'create', nodeType: definition.output, nodeId: id, position,
      ...(url ? { content: { type: 'media', url } as const } : {}) }, catalog)
    if (operation.type !== 'createNode') throw changed()
    if (!url) { operation.data.type = 'tool'; operation.data.params = {} }
    return stage(operation)
  }
  let sourceId = source.id
  if (source.data.value !== sourceUrl) {
    const selected = media(crypto.randomUUID(), { x: location.x + 520, y: location.y }, sourceUrl)
    sourceId = selected.nodeId
  }
  const toolPosition = { x: location.x + (sourceId === source.id ? 520 : 1040), y: location.y }
  const tool = createToolNode(staged, { type: 'createTool', nodeType: definition.nodeType, position: toolPosition, nodeId: receipt.nodeId }, catalog)
  if (tool.type !== 'createNode') throw changed()
  tool.data.params = { ...params }
  stage(tool)
  const edge = (sourceNodeId: string, targetNodeId: string, kind: 'image' | 'video') => operations.push({
    type: 'createEdge', edgeId: crypto.randomUUID(), sourceNodeId, targetNodeId,
    sourceHandle: kind + '_source', targetHandle: kind + '_target', extra: {},
  })
  edge(sourceId, receipt.nodeId, definition.input)
  for (const [index, id] of receipt.outputNodeIds.entries()) {
    media(id, { x: toolPosition.x + 520, y: toolPosition.y + index * 480 })
    edge(receipt.nodeId, id, definition.output)
  }
  return operations
}

/** Three remote processing tools share the ordinary ToolRuns ledger and never require a mounted sidebar.
 * @param api - Actor-bound task service, or undefined for an unsupported connection.
 * @param runtime - Resident graph writer, read proofs and execution reservations.
 * @returns Preflight, submission and recovery operations for the original Host process protocol.
 */
export function createAgentProcesses(api: CanvasToolRuns | undefined, runtime: AgentProcessRuntime) {
  const plans = new Map<string, ProcessPlan>()
  const bindings = new Map<string, ProcessBinding>()
  const started = new Set<string>()
  const submitting = new Set<string>()
  const submittingNodes = new Set<string>()
  let refreshing: Promise<void> | undefined
  const key = (id: string) => runtime.prefix + id
  const check = (version: string, sessionId: string, ids: string[], active: () => void) => {
    runtime.requireRead(version, sessionId, ids, active)
    if (!api || !runtime.active() || !runtime.snapshot().permissions.canExecute) throw new CanvasAgentError('READ_ONLY', '当前画布不允许执行处理')
  }
  function write(binding: ProcessBinding) {
    runtime.storage.setItem(key(binding.requestId), JSON.stringify(binding))
    bindings.set(binding.requestId, binding)
  }
  function begin(binding: ProcessBinding) {
    if (started.has(binding.requestId)) return
    if (!runtime.tracker.get(binding.requestId)) runtime.tracker.beginProcess(binding.requestId,
      { id: binding.nodeId, type: binding.generation.videos ? 'video' : 'image', position: { x: 0, y: 0 }, data: {} }, binding.generation)
    started.add(binding.requestId)
  }
  function publish(binding: ProcessBinding, patch: Parameters<AgentProcessRuntime['tracker']['publishProcess']>[1]) {
    begin(binding)
    runtime.tracker.publishProcess(binding.requestId, { operationId: binding.requestId, ...patch })
  }
  function restore() {
    for (let i = 0; i < runtime.storage.length; i++) {
      const name = runtime.storage.key(i)
      if (!name?.startsWith(runtime.prefix)) continue
      let value: unknown
      try { value = JSON.parse(runtime.storage.getItem(name) || '') }
      catch { throw failure('无法读取原处理记录，请保留本机数据并联系支持') }
      if (!object(value) || typeof value.requestId !== 'string' || name !== key(value.requestId) || typeof value.nodeId !== 'string' || typeof value.sourceNodeId !== 'string' ||
          !Array.isArray(value.outputNodeIds) || value.outputNodeIds.length < 1 || value.outputNodeIds.length > 20 ||
          value.outputNodeIds.some(id => typeof id !== 'string') || !Array.isArray(value.affectedNodeIds) || value.affectedNodeIds.length > 22 ||
          value.affectedNodeIds.some(id => typeof id !== 'string') || typeof value.version !== 'string' ||
          !isGenerationCounts(value.generation) ||
          (value.commandId !== undefined && typeof value.commandId !== 'string') ||
          (value.graphCommandId !== undefined && typeof value.graphCommandId !== 'string')) throw failure('原处理记录不完整，请保留本机数据并联系支持')
      const binding: ProcessBinding = { requestId: value.requestId, sourceNodeId: value.sourceNodeId, nodeId: value.nodeId,
        outputNodeIds: value.outputNodeIds as string[], affectedNodeIds: value.affectedNodeIds as string[], version: value.version,
        generation: value.generation, ...(typeof value.graphCommandId === 'string' ? { graphCommandId: value.graphCommandId } : {}), ...(typeof value.commandId === 'string' ? { commandId: value.commandId } : {}) }
      bindings.set(binding.requestId, binding)
      publish(binding, { phase: 'monitoring_unknown', version: null, outputs: [], error: {
        code: 'SUBMISSION_UNKNOWN', message: '正在核对原处理记录，请勿再次提交', retry: 'never_auto',
      } })
    }
  }
  async function preflight(
    context: CanvasContext,
    input: ProcessInput,
    version: string,
    sessionId: string,
    active: () => void,
  ): Promise<ProcessPlanReceipt> {
    check(version, sessionId, [input.sourceNodeId], active)
    if (!isKnownType(input.kind)) throw unsupportedMatting()
    const { sourceUrl, params } = resolveProcessParameters(context, input)
    // The old Host schema promises a fixed output count and cannot describe the newer dynamic PSD delivery.
    if (params.model === 'decompose-1.0-flash') throw new CanvasAgentError('UNSUPPORTED_NODE', '此分层模型使用动态 PSD 交付，请在节点原生面板执行')
    if (bindings.size >= 1024 || [...bindings.values()].some(binding => binding.sourceNodeId === input.sourceNodeId))
      throw new CanvasAgentError('NODE_BUSY', '请先核对原处理任务')
    const quote = await api!.quote(task({ input, sourceUrl, params }, input.sourceNodeId, version))
    check(version, sessionId, [input.sourceNodeId], active)
    if (sourceOf(context, input) !== sourceUrl) throw changed()
    if (!quote.can_submit) throw failure(quote.block_reason || '当前工具报价不能提交')
    const count = input.kind === 'image_layering' ? Number(params.num_layers) : 1
    if (!Number.isInteger(count) || count < 1 || count > 20) throw failure('当前处理数量不可确认')
    const receipt: ProcessPlanReceipt = { status: 'process_ready', canvasId: runtime.snapshot().canvasId, version,
      planId: crypto.randomUUID(), nodeId: crypto.randomUUID(), outputNodeIds: Array.from({ length: count }, () => crypto.randomUUID()),
      generation: { images: input.kind === 'video_upscale' ? 0 : count, videos: input.kind === 'video_upscale' ? count : 0 },
      quote: { points: quote.discounted_points, originalPoints: quote.original_points } }
    for (const [id, plan] of plans) if (Date.now() - plan.createdAt > 300000) plans.delete(id)
    if (plans.size >= 1024) throw failure('请先结束已有处理预检')
    plans.set(receipt.planId, { input: structuredClone(input), sourceUrl, params, quote, receipt, sessionId, createdAt: Date.now() })
    return structuredClone(receipt)
  }
  async function run(context: CanvasContext, planId: string, nodeId: string, version: string, generation: GenerationCounts,
    requestId: string, sessionId: string, active: () => void): Promise<ProcessSubmittedReceipt | ProcessPartialReceipt> {
    const plan = plans.get(planId)
    if (!plan || plan.receipt.nodeId !== nodeId || plan.sessionId !== sessionId || Date.now() - plan.createdAt > 300000 ||
        plan.receipt.version !== version || !sameGenerationCounts(generation, plan.receipt.generation)) throw changed()
    const ids = [plan.input.sourceNodeId]
    check(version, sessionId, ids, active)
    const current = resolveProcessParameters(context, plan.input)
    if (current.sourceUrl !== plan.sourceUrl || canonicalJson(current.params) !== canonicalJson(plan.params)) throw changed()
    const operations = planAgentProcessGraph(runtime.snapshot(), runtime.catalog(), plan)
    const affectedNodeIds = operations.flatMap(op => op.type === 'createNode' ? [op.nodeId] : [])
    const binding: ProcessBinding = {
      requestId,
      sourceNodeId: plan.input.sourceNodeId,
      nodeId,
      outputNodeIds: plan.receipt.outputNodeIds,
      affectedNodeIds,
      generation,
      version,
    }
    if (bindings.has(requestId)) throw new CanvasAgentError('DUPLICATE_REQUEST_MISMATCH', '原处理已登记，请核对原回执')
    write(binding)
    submitting.add(requestId)
    submittingNodes.add(nodeId)
    plans.delete(planId)
    publish(binding, { phase: 'submitted', version, outputs: [] })
    let graphConfirmed = false, record: ToolRecord | undefined
    try {
      binding.version = await runtime.commit(operations, version, sessionId, requestId + ':graph', active)
      graphConfirmed = true
      write(binding)
      const input = task(plan, nodeId, binding.version, binding.outputNodeIds)
      await runtime.execute([...ids, ...affectedNodeIds], binding.version, sessionId, active, async (identity, verify) => {
        verify()
        const final = await api!.quote(input)
        verify()
        if (
          !final.can_submit ||
            final.billing_account_id !== plan.quote.billing_account_id ||
            final.discounted_points > plan.quote.discounted_points
        )
          throw new CollaborationError('PRICE_CHANGED', '费用或付款账号已变化，请重新试算')
        record = await api!.prepare(input, final)
        binding.commandId = record.intent.commandId
        write(binding)
        record = await api!.send(record, identity, verify)
        if (!record.accepted) throw changed()
      })
      runtime.balance()
      await runtime.recover()
      await refresh()
      return { status: 'process_submitted', canvasId: runtime.snapshot().canvasId, version: runtime.snapshot().collaborationVersion,
        nodeId, outputNodeIds: binding.outputNodeIds, operationId: requestId, taskId: record?.accepted?.taskId, generation }
    } catch (error) {
      let ledgerUnavailable = false
      if (record) {
        try { record = api!.records().find(item => item.intent.commandId === record!.intent.commandId) ?? record }
        catch { ledgerUnavailable = true }
      }
      if (object(error) && typeof error.graphCommandId === 'string') {
        binding.graphCommandId = error.graphCommandId
        write(binding)
      }
      const uncertain = ledgerUnavailable || record?.attempted || (object(error) && error.requestPhase === 'sent_unknown')
      if (!graphConfirmed && !uncertain) {
        runtime.storage.removeItem(key(requestId)); bindings.delete(requestId)
        publish(binding, { phase: 'failed', version, outputs: [], error: { code: 'RUN_REJECTED', message: '处理未提交', retry: 'read_first' } })
        throw error
      }
      if (!record && !uncertain) { runtime.storage.removeItem(key(requestId)); bindings.delete(requestId) }
      const message = error instanceof Error ? error.message.slice(0, 2048) : '处理结果尚未确认，请核对画布'
      const detail = { code: uncertain ? 'SUBMISSION_UNKNOWN' as const : 'RUN_REJECTED' as const, message, retry: 'never_auto' as const }
      publish(binding, { phase: uncertain ? 'submission_unknown' : 'failed', version: uncertain ? null : binding.version,
        outputs: [], error: detail, ...(record?.accepted ? { nodeTaskId: record.accepted.taskId } : {}) })
      return { status: 'process_partial', canvasId: runtime.snapshot().canvasId, version: uncertain ? null : binding.version,
        nodeId, affectedNodeIds, operationId: requestId, ...(record?.accepted ? { taskId: record.accepted.taskId } : {}), error: detail }
    } finally { submitting.delete(requestId); submittingNodes.delete(nodeId); runtime.notify() }
  }
  /** Native tool recovery owns receipt polling. This observer only maps confirmed results into old Host messages. */
  async function inspect() {
    if (!api || !runtime.active()) return
    const records = api.records()
    for (const binding of bindings.values()) {
      if (submitting.has(binding.requestId)) continue
      const record = records.find(item => item.intent.commandId === binding.commandId)
      if (!record) {
        const graphOutcome = !binding.commandId && binding.graphCommandId ? await runtime.resolveGraph(binding.graphCommandId) : undefined
        if (!binding.commandId && (graphOutcome === 'COMMITTED' || graphOutcome === 'CANCELLED' ||
            (!binding.graphCommandId &&
              binding.affectedNodeIds.every(id => runtime.snapshot().graph.nodes.some(node => node.id === id))))
        ) {
          publish(binding, { phase: 'failed', version: runtime.snapshot().collaborationVersion, outputs: [], error: {
            code: 'RUN_REJECTED', message: graphOutcome === 'CANCELLED' ? '原画布变更未提交，原处理已结束' : '原处理节点已保存，任务尚未提交，请核对保留的节点', retry: 'user_decision',
          } })
          runtime.storage.removeItem(key(binding.requestId)); bindings.delete(binding.requestId)
        }
        continue
      }
      if (record.cancelled) {
        publish(binding, { phase: 'failed', version: runtime.snapshot().collaborationVersion, outputs: [], error: {
          code: 'RUN_REJECTED', message: '原处理未受理，已取消原请求', retry: 'read_first',
        } })
        runtime.storage.removeItem(key(binding.requestId)); bindings.delete(binding.requestId); continue
      }
      if (!record.accepted) continue
      if (!toolFinished(record) || record.projectionPending) {
        publish(binding, { phase: record.task?.status === 'RUNNING' ? 'running' : 'submitted',
          version: runtime.snapshot().collaborationVersion, outputs: [], nodeTaskId: record.accepted.taskId })
        continue
      }
      const result = record.task?.result
      const info = object(result) && object(result.childNodeInfo) ? result.childNodeInfo : undefined
      const snapshot = runtime.snapshot()
      const products = binding.outputNodeIds.flatMap((id) => {
        const url = info?.[id]
        const node = snapshot.graph.nodes.find(item => item.id === id)
        return typeof url === 'string' && node?.data.value === url ? [{ nodeId: id, url }] : []
      })
      const completed = record.task?.status === 'SUCCEEDED' && products.length === binding.outputNodeIds.length
      if (record.task?.status === 'SUCCEEDED' && !products.length) {
        publish(binding, { phase: 'monitoring_unknown', version: snapshot.collaborationVersion, outputs: [], error: {
          code: 'SUBMISSION_UNKNOWN', message: '任务已结束，画布尚未确认本次结果', retry: 'never_auto',
        } })
        continue
      }
      publish(binding, { phase: completed ? 'completed' : 'failed', version: snapshot.collaborationVersion,
        outputs: products.map(product => product.url), products, nodeTaskId: record.accepted.taskId,
        ...(!completed ? { error: { code: 'RUN_REJECTED' as const, message: '原处理未完整返回结果', retry: 'user_decision' as const } } : {}) })
      runtime.storage.removeItem(key(binding.requestId)); bindings.delete(binding.requestId)
    }
  }
  function refresh() {
    refreshing ??= inspect().finally(() => { refreshing = undefined })
    return refreshing
  }
  return { preflight, run, refresh, restore, submittingNodes, hasPending: () => submitting.size > 0 || bindings.size > 0 }
}
