import { canonicalJson, CollaborationError, decimal, intentHash, type Decimal, type EditOperation, type SessionIdentity } from './protocol'

export interface RunQuote {
  original_points: number
  discounted_points: number
  discount_applied: boolean
  display_estimated_points?: number
  canvas_version: Decimal
  billing_account_id: Decimal
  pricing_version: string | null
  can_submit?: boolean
  block_reason?: string | null
  remaining_quota_points?: number | null
}
export interface RunPayload {
  expectedCanvasVersion: Decimal
  executeStrategy: 'single' | 'total'
  expectedPricingVersion: string
  maxPoints: number
  targetNodeIds: string[]
  groupId?: string
}
export interface RunIntent {
  commandId: string
  payload: RunPayload
  requestHash: string
  preparedAt: string
  expectedBillingAccountId: Decimal
}
export interface RunAccepted {
  commandId: string
  taskId: Decimal
  status: string
  accountId: Decimal
  actorUserId: Decimal
  pricingVersion: string
  groupId?: string
  effectiveNodeIds?: string[]
}
export interface RunStatus extends Omit<RunAccepted, 'commandId' | 'accountId' | 'pricingVersion'> {
  accountId: Decimal | null
  canvasId: Decimal
  dispatchStatus: string
  billingStatus: string
}
export interface RunResult { status: 'NOT_FOUND' | 'CANCELLED' | 'COMMITTED'; result: RunAccepted | null }
export interface RunApi {
  quote(version: string, targets: string[], strategy: 'single' | 'total', draftOperations?: EditOperation[]): Promise<RunQuote>
  prepare(quote: RunQuote, targets: string[], strategy: 'single' | 'total', groupId?: string): Promise<RunIntent>
  send(intent: RunIntent, currentSession: () => SessionIdentity | undefined, onDispatch?: () => void): Promise<RunAccepted | undefined>
  pending(): RunIntent[]
  resolve(intent: RunIntent, cancel?: boolean): Promise<RunResult>
  read(taskId: string): Promise<RunStatus>
}
type Request = (path: string, body?: object, method?: 'GET' | 'POST', preserveTaskId?: boolean) => Promise<unknown>
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
function invalid(): never { throw new CollaborationError('INVALID_PROTOCOL', '生成服务响应格式无效') }
const amount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 2147483647
const validCommand = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(value)
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
export function isIntent(value: unknown): value is RunIntent {
  if (!object(value) || !validCommand(value.commandId) || !object(value.payload) || typeof value.requestHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.requestHash) || !text(value.preparedAt) || !text(value.expectedBillingAccountId)) return false
  const payload = value.payload
  return text(payload.expectedCanvasVersion) && ['single', 'total'].includes(String(payload.executeStrategy)) &&
    text(payload.expectedPricingVersion) && amount(payload.maxPoints) && Array.isArray(payload.targetNodeIds) &&
    payload.targetNodeIds.length > 0 && payload.targetNodeIds.every(text) && (payload.groupId === undefined ||
      (text(payload.groupId) && payload.executeStrategy === 'total' && payload.targetNodeIds.length === 1 && payload.targetNodeIds[0] === payload.groupId))
}

export const runTerminal = (status: string) => ['SUCCEEDED', 'PARTIAL_SUCCEEDED', 'FAILED', 'CANCELLED'].includes(status)
export const runFinished = (task: RunStatus) => runTerminal(task.status) &&
  (task.dispatchStatus === 'LEGACY' || ['SETTLED', 'PARTIAL_SETTLED', 'REFUNDED'].includes(task.billingStatus) || (task.status === 'FAILED' && task.billingStatus === 'NOT_FOUND'))

/** Preserve the backend's JSON Long task ID before parsing the response. */
export function parseWorkflowTaskResponse(raw: string): unknown {
  return JSON.parse(raw.replace(/("taskId"\s*:\s*)(\d+)(?=\s*[,}])|"(?:\\.|[^"\\])*"/g,
    (token, key: string | undefined, id: string | undefined) => key ? `${key}"${id}"` : token))
}
const statuses: Record<string, string> = { INIT: 'ACCEPTED', ACCEPTED: 'ACCEPTED', RUNNING: 'RUNNING', SUCCESS: 'SUCCEEDED', SUCCEEDED: 'SUCCEEDED', PARTIAL_SUCCESS: 'PARTIAL_SUCCEEDED', PARTIAL_SUCCEEDED: 'PARTIAL_SUCCEEDED', FAILURE: 'FAILED', FAILED: 'FAILED', INTERRUPT: 'CANCELLED', CANCELLED: 'CANCELLED' }

/** Baseline run intents are scoped to the desktop environment, actor, and canvas. */
export class CanvasRuns implements RunApi {
  private readonly prefix: string
  private readonly base: string
  constructor(
    readonly canvasId: Decimal,
    readonly actorUserId: Decimal,
    environment: string,
    private readonly storage: Storage,
    private readonly request: Request,
  ) {
    decimal(canvasId); decimal(actorUserId)
    if (!['test', 'production'].includes(environment)) invalid()
    this.prefix = `dsh:collaboration:v1:${environment}:${actorUserId}:${canvasId}:run-intent:`
    this.base = `/game-ai-editor-center/api/v2/canvases/${canvasId}`
  }
  async quote(version: string, targets: string[], strategy: 'single' | 'total', draftOperations?: EditOperation[]): Promise<RunQuote> {
    const value = await this.request(`/game-ai-editor-center/api/v2/workflow/invoke?canvasId=${this.canvasId}&quote=true`, {
      expectedCanvasVersion: decimal(version), targetNodeIds: targets, executeStrategy: strategy,
      ...(draftOperations ? { draftOperations } : {}),
    })
    if (!object(value) || !amount(value.original_points) || !amount(value.discounted_points) || typeof value.discount_applied !== 'boolean' ||
      (value.pricing_version !== null && !text(value.pricing_version)) || typeof value.canvas_version !== 'string' || typeof value.billing_account_id !== 'string' ||
      (value.can_submit !== undefined && typeof value.can_submit !== 'boolean') ||
      (value.remaining_quota_points !== undefined && value.remaining_quota_points !== null && !amount(value.remaining_quota_points)) ||
      (value.display_estimated_points !== undefined && !amount(value.display_estimated_points)) ||
      (value.block_reason !== undefined && value.block_reason !== null && typeof value.block_reason !== 'string')) invalid()
    decimal(value.canvas_version); decimal(value.billing_account_id)
    return {
      original_points: value.original_points, discounted_points: value.discounted_points, discount_applied: value.discount_applied,
      canvas_version: value.canvas_version, billing_account_id: value.billing_account_id, pricing_version: value.pricing_version,
      ...(value.can_submit === undefined ? {} : { can_submit: value.can_submit }),
      ...(value.block_reason === undefined ? {} : { block_reason: value.block_reason }),
      ...(value.remaining_quota_points === undefined ? {} : { remaining_quota_points: value.remaining_quota_points }),
      ...(value.display_estimated_points === undefined ? {} : { display_estimated_points: value.display_estimated_points }),
    }
  }
  pending(): RunIntent[] {
    const intents: RunIntent[] = []
    for (let index = 0; index < this.storage.length; index++) {
      const key = this.storage.key(index)
      if (!key?.startsWith(this.prefix)) continue
      try {
        const value: unknown = JSON.parse(this.storage.getItem(key) || '')
        if (!isIntent(value) || key !== this.prefix + value.commandId) throw new Error()
        intents.push(value)
      } catch { throw new CollaborationError('DRAFT_DATA_INVALID', '存在无法读取的生成提交记录，请先保留本机数据') }
    }
    return intents
  }
  async prepare(quote: RunQuote, targets: string[], strategy: 'single' | 'total', groupId?: string): Promise<RunIntent> {
    if (!amount(quote.discounted_points) || !text(quote.pricing_version) || quote.can_submit === false)
      throw new CollaborationError('QUOTE_UNAVAILABLE', '当前报价不能提交生成，请重新试算')
    if (!targets.length || targets.some(target => !text(target))) throw new CollaborationError('INVALID_ARGUMENT', '请选择生成节点')
    if (groupId !== undefined && (strategy !== 'total' || targets.length !== 1 || targets[0] !== groupId))
      throw new CollaborationError('INVALID_ARGUMENT', '分组执行只能指定当前组')
    const payload: RunPayload = { expectedCanvasVersion: decimal(quote.canvas_version), executeStrategy: strategy,
      expectedPricingVersion: quote.pricing_version,
      maxPoints: quote.discounted_points,
      targetNodeIds: [...new Set(targets)].sort(),
      ...(groupId ? { groupId } : {}),
    }
    return { commandId: crypto.randomUUID(), payload, requestHash: await intentHash(this.canvasId, this.actorUserId, 'RUN', payload),
      preparedAt: new Date().toISOString(), expectedBillingAccountId: decimal(quote.billing_account_id) }
  }
  async send(
    intent: RunIntent,
    currentSession: () => SessionIdentity | undefined,
    onDispatch?: () => void,
  ): Promise<RunAccepted | undefined> {
    await this.check(intent)
    const identity = currentSession()
    if (!identity) return
    if (this.storage.getItem(this.prefix + intent.commandId) !== null)
      throw new CollaborationError('REQUEST_RESULT_UNKNOWN', '原生成请求尚未确认，请先查询')
    try { this.storage.setItem(this.prefix + intent.commandId, canonicalJson(intent)) }
    catch { throw new CollaborationError('DRAFT_STORAGE_UNAVAILABLE', '无法保存生成提交记录，请先释放浏览器存储空间') }
    const request = this.request(`/game-ai-editor-center/api/v2/workflow/invoke?canvasId=${this.canvasId}`, { ...intent.payload, ...identity, commandId: intent.commandId })
    onDispatch?.()
    const value = await request
    const result = this.accepted(value, intent)
    this.remember(result)
    this.storage.removeItem(this.prefix + intent.commandId)
    return result
  }
  async resolve(intent: RunIntent, cancel = false): Promise<RunResult> {
    await this.check(intent)
    const path = `${this.base}/commands/${encodeURIComponent(intent.commandId)}`
    const value = cancel ? await this.request(`${path}/cancel`, { requestHash: intent.requestHash }) : await this.request(path, undefined, 'GET')
    if (!object(value) || value.commandId !== intent.commandId || !['NOT_FOUND', 'CANCELLED', 'COMMITTED'].includes(String(value.status))) invalid()
    if (value.status !== 'COMMITTED') {
      if (value.result !== null) invalid()
      if (value.status === 'CANCELLED') this.storage.removeItem(this.prefix + intent.commandId)
      return { status: value.status as 'NOT_FOUND' | 'CANCELLED', result: null }
    }
    const result = this.accepted(value.result, intent)
    this.remember(result)
    this.storage.removeItem(this.prefix + intent.commandId)
    return { status: 'COMMITTED', result }
  }
  async read(taskId: string): Promise<RunStatus> {
    let value: unknown
    try { value = await this.request(`/game-ai-editor-center/api/v2/workflow/getTask?canvasId=${this.canvasId}`, { id: decimal(taskId) }, 'POST', true) }
    catch (error) {
      if (error instanceof CollaborationError && error.code === 'RECORD_NOT_EXISTED') throw new CollaborationError('NOT_FOUND', error.message, error.details)
      throw error
    }
    if (!object(value) || typeof value.status !== 'string' || typeof value.taskId !== 'string' || value.taskId !== taskId ||
      value.canvasId !== this.canvasId || value.actorUserId !== this.actorUserId || (value.accountId !== null && typeof value.accountId !== 'string') ||
      typeof value.dispatchStatus !== 'string' || typeof value.billingStatus !== 'string') invalid()
    if (value.accountId !== null) decimal(value.accountId)
    const status = statuses[value.status.toUpperCase()]
    if (!status) throw new CollaborationError('TASK_STATE_UNAVAILABLE', '任务状态暂不可用，请重试')
    return { ...value, status } as RunStatus
  }
  private accepted(value: unknown, intent: RunIntent): RunAccepted {
    if (
      !object(value) ||
      value.commandId !== intent.commandId ||
      value.actorUserId !== this.actorUserId ||
      value.groupId !== intent.payload.groupId ||
      typeof value.taskId !== 'string' || value.accountId !== intent.expectedBillingAccountId || !text(value.status) ||
      value.pricingVersion !== intent.payload.expectedPricingVersion ||
      (value.maxPoints !== undefined && value.maxPoints !== intent.payload.maxPoints)
    )
      invalid()
    if (value.effectiveNodeIds !== undefined && (!Array.isArray(value.effectiveNodeIds) || !value.effectiveNodeIds.length ||
      value.effectiveNodeIds.length > 512 || !value.effectiveNodeIds.every(text) ||
      new Set(value.effectiveNodeIds).size !== value.effectiveNodeIds.length)) invalid()
    decimal(value.taskId); decimal(value.accountId)
    return { ...value, commandId: intent.commandId, taskId: value.taskId, status: value.status, accountId: intent.expectedBillingAccountId,
      actorUserId: this.actorUserId, pricingVersion: intent.payload.expectedPricingVersion,
      ...(intent.payload.groupId ? { groupId: intent.payload.groupId } : {}) }
  }
  private async check(intent: RunIntent) {
    if (!isIntent(intent) || intent.requestHash !== await intentHash(this.canvasId, this.actorUserId, 'RUN', intent.payload))
      throw new CollaborationError('INTENT_CHANGED', '生成提交记录已变化，不能重新提交')
  }
  private remember(result: RunAccepted) {
    try { this.storage.setItem(this.prefix.slice(0, -'run-intent:'.length) + 'latest-run', canonicalJson(result)) }
    catch { throw new CollaborationError('DRAFT_STORAGE_UNAVAILABLE', '无法保存生成任务记录，请先释放浏览器存储空间') }
  }
}
