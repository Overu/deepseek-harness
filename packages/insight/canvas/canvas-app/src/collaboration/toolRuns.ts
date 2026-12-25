import { canonicalJson, CollaborationError, decimal, intentHash } from './protocol'
import type { Decimal, JsonObject, SessionIdentity } from './protocol'

/** Desktop requests are bound to the current actor by the canvas transport. */
export type ToolRequest = (path: string, body?: object, method?: 'GET' | 'POST') => Promise<unknown>

export interface ToolInput {
  expectedCanvasVersion: Decimal
  type: string
  nodeId: string
  data: JsonObject
}
export interface ToolQuote {
  original_points: number
  discounted_points: number
  discount_applied: boolean
  canvas_version: Decimal
  billing_account_id: Decimal | null
  pricing_version: string
  tool_type: string
  node_id: string
  can_submit: boolean
  block_reason: string | null
  remaining_quota_points?: number | null
  pricing_scope?: 'STORYBOARD_IMAGES'
}
export interface ToolPayload extends ToolInput {
  expectedPricingVersion: string
  maxPoints: number
}
export interface ToolIntent {
  commandId: string
  payload: ToolPayload
  requestHash: string
  preparedAt: string
}
export interface ToolAccepted {
  commandId: string
  taskId: Decimal
  externalTaskId: string
  actorUserId: Decimal
  status: 'ACCEPTED' | 'FAILED'
  accountId: Decimal | null
  pricingVersion: string
}
export interface ToolTask {
  taskId: Decimal
  externalTaskId: string
  sourceTaskId?: string | null
  actorUserId: Decimal
  canvasId: Decimal
  status: 'ACCEPTED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED'
  dispatchStatus: string
  accountId: Decimal | null
  pricingVersion: string
  failureCode: string | null
  billingStatus: 'NOT_REQUIRED' | 'UNKNOWN' | 'NOT_FOUND' | 'RESERVED' | 'SETTLED' | 'PARTIAL_SETTLED' | 'REFUNDED'
  deductDetailId: Decimal | null
  result: JsonObject | null
  imageTaskId?: Decimal | null
}
export interface ToolRecord {
  projectionPending?: boolean
  intent: ToolIntent
  attempted: boolean
  accepted: ToolAccepted | null
  task: ToolTask | null
  cancelled: boolean
}
interface ToolCommandResult {
  commandId: string
  status: 'NOT_FOUND' | 'CANCELLED' | 'COMMITTED'
  result: ToolAccepted | null
}
const taskTerminal = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED'])
const billingTerminal = new Set(['NOT_REQUIRED', 'SETTLED', 'PARTIAL_SETTLED', 'REFUNDED'])
const storyboard = (type: string) => type === 'STORYBOARD_BATCH_GENERATE'
const billingFinal = (type: string, task: ToolTask) =>
  (task.status === 'FAILED' && task.billingStatus === 'NOT_FOUND') ||
  (billingTerminal.has(task.billingStatus) && !(storyboard(type) && task.billingStatus === 'NOT_REQUIRED' && !taskTerminal.has(task.status)))
export const toolFinished = (record: ToolRecord) =>
  record.cancelled || (!!record.task && taskTerminal.has(record.task.status) && billingFinal(record.intent.payload.type, record.task))
/** A finished task can still be waiting for its output to appear in the resident graph. */
export const toolPending = (record: ToolRecord) => !toolFinished(record) || record.projectionPending === true
const invalid = () => new CollaborationError('INVALID_PROTOCOL', '工具回执与原任务不一致，请保留原记录并重新查询')
const validId = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(value)

const externalTaskPath = (canvas: Decimal, action = '') => `/game-ai-editor-center/api/v2/workflow/external-task${action}?canvasId=${encodeURIComponent(canvas)}`

/** Keep every original tool intent until both its execution and existing billing have a confirmed result. */
export class CanvasToolRuns {
  private readonly prefix: string
  private readonly base: string
  constructor(
    readonly canvasId: Decimal,
    readonly actorUserId: Decimal,
    environment: string,
    private readonly storage: Storage,
    private readonly call: ToolRequest,
  ) {
    decimal(canvasId)
    decimal(actorUserId)
    if (!['test', 'production'].includes(environment)) throw invalid()
    this.prefix = `dsh:collaboration:v1:${environment}:${actorUserId}:${canvasId}:tool-run:`
    this.base = `/game-ai-editor-center/api/v2/canvases/${canvasId}`
  }
  /** Quote the tool against a specific canvas version and the current actor. */
  async quote(input: ToolInput): Promise<ToolQuote> {
    const value = await this.call(`${externalTaskPath(this.canvasId)}&quote=true`, input)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
    const quote = value as Partial<ToolQuote>
    if (
      !Number.isSafeInteger(quote.original_points) || quote.original_points! < 0 ||
      !Number.isSafeInteger(quote.discounted_points) || quote.discounted_points! < 0 ||
      typeof quote.discount_applied !== 'boolean' || quote.canvas_version !== input.expectedCanvasVersion ||
      quote.tool_type !== input.type || quote.node_id !== input.nodeId ||
      typeof quote.pricing_version !== 'string' || !quote.pricing_version ||
      typeof quote.can_submit !== 'boolean' ||
      (quote.can_submit && storyboard(input.type) && (quote.pricing_scope !== 'STORYBOARD_IMAGES' || quote.billing_account_id === null)) ||
      (quote.block_reason !== null && typeof quote.block_reason !== 'string') ||
      (quote.billing_account_id !== null && typeof quote.billing_account_id !== 'string') ||
      (quote.remaining_quota_points != null && (!Number.isSafeInteger(quote.remaining_quota_points) || quote.remaining_quota_points < 0))
    ) throw invalid()
    decimal(quote.canvas_version)
    if (quote.billing_account_id !== null) decimal(quote.billing_account_id)
    return quote as ToolQuote
  }
  private async request<T>(path: string, body?: object, method?: 'GET' | 'POST'): Promise<T> {
    return await this.call(path, body, method) as T
  }
  records(): ToolRecord[] {
    try {
      const result: ToolRecord[] = []
      for (let index = 0; index < this.storage.length; index++) {
        const key = this.storage.key(index)
        if (!key?.startsWith(this.prefix)) continue
        const record = JSON.parse(this.storage.getItem(key) || '') as ToolRecord
        this.validate(record)
        if (key !== this.prefix + record.intent.commandId) throw invalid()
        result.push(record)
      }
      return result.sort((a, b) => a.intent.preparedAt.localeCompare(b.intent.preparedAt))
    } catch {
      throw new CollaborationError('DRAFT_DATA_INVALID', '无法读取原工具记录，请保留浏览器数据并联系支持')
    }
  }
  async prepare(input: ToolInput, quote: ToolQuote): Promise<ToolRecord> {
    if (
      !quote.can_submit ||
      !Number.isSafeInteger(quote.discounted_points) ||
      quote.discounted_points < 0 ||
      quote.discounted_points > 2147483647 ||
      quote.canvas_version !== input.expectedCanvasVersion ||
      quote.tool_type !== input.type ||
      quote.node_id !== input.nodeId ||
      typeof quote.pricing_version !== 'string' ||
      !quote.pricing_version ||
      quote.pricing_version.length > 128 ||
      (storyboard(input.type) && (quote.pricing_scope !== 'STORYBOARD_IMAGES' || quote.billing_account_id === null))
    ) {
      throw new CollaborationError('QUOTE_UNAVAILABLE', '当前工具报价不能提交，请重新试算')
    }
    if (this.records().some(record => record.intent.payload.nodeId === input.nodeId && toolPending(record))) {
      throw new CollaborationError('TOOL_PENDING', '请先确认该节点原工具任务的结果')
    }
    const payload: ToolPayload = JSON.parse(
      canonicalJson({
        expectedCanvasVersion: decimal(input.expectedCanvasVersion),
        type: input.type,
        nodeId: input.nodeId,
        data: input.data,
        expectedPricingVersion: quote.pricing_version,
        maxPoints: quote.discounted_points,
      }),
    )
    const record: ToolRecord = {
      intent: {
        commandId: crypto.randomUUID(),
        payload,
        requestHash: await intentHash(this.canvasId, this.actorUserId, 'TOOL_RUN', payload),
        preparedAt: new Date().toISOString(),
      },
      attempted: false,
      accepted: null,
      task: null,
      cancelled: false,
    }
    this.validate(record)
    // Another page may have stored an intent while the digest was being calculated.
    if (this.records().some(item => item.intent.payload.nodeId === input.nodeId && toolPending(item))) throw new CollaborationError('TOOL_PENDING', '该节点已有待确认的工具任务')
    this.store(record)
    return record
  }
  async send(record: ToolRecord, identity: SessionIdentity, beforeSubmit?: () => void, onDispatch?: () => void): Promise<ToolRecord> {
    const current = await this.check(record)
    if (current.accepted || current.cancelled) return current
    if (current.attempted) throw new CollaborationError('TOOL_RESULT_UNKNOWN', '请先查询原提交，不能再次直接发送')
    return this.deliver(current, identity, beforeSubmit, onDispatch)
  }
  async resolve(record: ToolRecord, cancel = false): Promise<ToolRecord> {
    const current = await this.check(record)
    if (current.accepted || current.cancelled) return current
    const at = `${this.base}/commands/${encodeURIComponent(current.intent.commandId)}`
    const result = cancel
      ? await this.request<ToolCommandResult>(`${at}/cancel`, { requestHash: current.intent.requestHash })
      : await this.request<ToolCommandResult>(at, undefined, 'GET')
    if (result.commandId !== current.intent.commandId || !['NOT_FOUND', 'CANCELLED', 'COMMITTED'].includes(result.status)) throw invalid()
    const latest = await this.check(current)
    if (latest.accepted || latest.cancelled) return latest
    if (result.status === 'COMMITTED') return this.accept(latest, result.result)
    if (result.result !== null) throw invalid()
    if (result.status === 'CANCELLED') {
      const next = { ...latest, cancelled: true }
      this.store(next)
      return next
    }
    return latest
  }
  /** Explicit user continuation queries first, then resends exactly the same frozen intent if absent. */
  async continueOriginal(record: ToolRecord, identity: SessionIdentity): Promise<ToolRecord> {
    const found = await this.resolve(record)
    if (found.accepted || found.cancelled) return found
    return this.deliver(await this.check(found), identity)
  }
  async read(record: ToolRecord): Promise<ToolRecord> {
    const current = await this.check(record)
    if (!current.accepted) return this.resolve(current)
    const task = await this.request<ToolTask>(externalTaskPath(this.canvasId, '/result'), { taskId: current.accepted.taskId })
    this.validateTask(current.accepted, task, current.intent.payload.type)
    const latest = await this.check(current)
    const previousImage = latest.task?.imageTaskId
    if (storyboard(current.intent.payload.type) && previousImage) {
      if (task.imageTaskId && task.imageTaskId !== previousImage) throw invalid()
      // An older prompt-only response must not erase an already confirmed image workflow or its ledger.
      if (!task.imageTaskId && task.billingStatus === 'NOT_REQUIRED') return latest
    }
    if (latest.task && taskTerminal.has(latest.task.status)) {
      if (!taskTerminal.has(task.status)) return latest
      if (
        task.status !== latest.task.status ||
        canonicalJson(task.result) !== canonicalJson(latest.task.result) ||
        task.failureCode !== latest.task.failureCode
      )
        throw invalid()
    }
    let merged = previousImage ? { ...task, imageTaskId: previousImage } : task
    if (latest.task && billingFinal(current.intent.payload.type, latest.task)) {
      if (
        billingFinal(current.intent.payload.type, task) &&
        (task.billingStatus !== latest.task.billingStatus || task.deductDetailId !== latest.task.deductDetailId)
      )
        throw invalid()
      merged = { ...merged, billingStatus: latest.task.billingStatus, deductDetailId: latest.task.deductDetailId }
    }
    const next = { ...latest, task: merged }
    if (!toolFinished(latest) && toolFinished(next)) next.projectionPending = true
    this.store(next)
    return next
  }
  /** A terminal receipt remains pending across reloads until the graph has been read successfully. */
  async confirmProjection(record: ToolRecord) {
    const current = await this.check(record)
    if (!current.projectionPending || !toolFinished(current)) return
    delete current.projectionPending
    this.store(current)
  }
  async dismiss(record: ToolRecord) {
    const current = await this.check(record)
    if (toolPending(current)) throw new CollaborationError('TOOL_RESULT_UNKNOWN', '执行或赛点结果尚未确认，请继续查询原任务')
    this.storage.removeItem(this.prefix + current.intent.commandId)
  }
  private async deliver(
    record: ToolRecord,
    identity: SessionIdentity,
    beforeSubmit?: () => void,
    onDispatch?: () => void,
  ): Promise<ToolRecord> {
    const current = await this.check(record)
    if (current.accepted || current.cancelled) return current
    beforeSubmit?.()
    const next = { ...current, attempted: true }
    this.store(next) // Persist before sending any network request.
    const { sessionId, sessionEpoch, connectionId } = identity
    const request = this.request<ToolAccepted>(externalTaskPath(this.canvasId), {
      ...next.intent.payload, sessionId, sessionEpoch, connectionId, commandId: next.intent.commandId,
    })
    onDispatch?.()
    const result = await request
    return this.accept(await this.check(next), result)
  }
  private accept(record: ToolRecord, accepted: ToolAccepted | null): ToolRecord {
    if (!accepted || record.cancelled) throw invalid()
    this.validateAccepted(record.intent, accepted)
    if (record.accepted) {
      if (canonicalJson(record.accepted) !== canonicalJson(accepted)) throw invalid()
      return record
    }
    const next = { ...record, accepted }
    this.store(next)
    return next
  }
  private async check(record: ToolRecord): Promise<ToolRecord> {
    const current = this.records().find(item => item.intent.commandId === record.intent.commandId)
    if (
      !current ||
      canonicalJson(current.intent) !== canonicalJson(record.intent) ||
      current.intent.requestHash !== (await intentHash(this.canvasId, this.actorUserId, 'TOOL_RUN', current.intent.payload))
    ) {
      throw new CollaborationError('INTENT_CHANGED', '原工具提交记录已变化，请重新读取')
    }
    // Digest yields to other pages and callbacks. Observe their receipt/cancellation again before a write.
    const latest = this.records().find(item => item.intent.commandId === record.intent.commandId)
    if (!latest || canonicalJson(latest.intent) !== canonicalJson(current.intent)) throw new CollaborationError('INTENT_CHANGED', '原工具提交记录已变化，请重新读取')
    return latest
  }
  private validate(record: ToolRecord) {
    const intent = record?.intent,
      payload = intent?.payload
    if (
      !intent ||
      !validId(intent.commandId) ||
      !/^[a-f0-9]{64}$/.test(intent.requestHash) ||
      typeof intent.preparedAt !== 'string' ||
      !payload ||
      typeof payload.type !== 'string' ||
      !payload.type ||
      payload.type.length > 64 ||
      typeof payload.nodeId !== 'string' ||
      !payload.nodeId ||
      payload.nodeId.length > 64 ||
      !payload.data ||
      typeof payload.data !== 'object' ||
      Array.isArray(payload.data) ||
      typeof payload.expectedPricingVersion !== 'string' ||
      !payload.expectedPricingVersion ||
      payload.expectedPricingVersion.length > 128 ||
      !Number.isSafeInteger(payload.maxPoints) ||
      payload.maxPoints < 0 ||
      payload.maxPoints > 2147483647 ||
      (record.projectionPending !== undefined && typeof record.projectionPending !== 'boolean') ||
      typeof record.attempted !== 'boolean' ||
      typeof record.cancelled !== 'boolean' ||
      (record.cancelled && record.accepted !== null)
    )
      throw invalid()
    decimal(payload.expectedCanvasVersion)
    if (new TextEncoder().encode(canonicalJson(payload)).length > 260096) throw new CollaborationError('INVALID_ARGUMENT', '工具参数过大，请减少本次处理内容')
    if (record.accepted !== null) this.validateAccepted(intent, record.accepted)
    if (record.task !== null) {
      if (!record.accepted) throw invalid()
      this.validateTask(record.accepted, record.task, payload.type)
    }
  }
  private validateAccepted(intent: ToolIntent, result: ToolAccepted) {
    if (
      !result ||
      result.commandId !== intent.commandId ||
      result.actorUserId !== this.actorUserId ||
      !['ACCEPTED', 'FAILED'].includes(result.status) ||
      result.pricingVersion !== intent.payload.expectedPricingVersion ||
      typeof result.externalTaskId !== 'string' ||
      !result.externalTaskId
    )
      throw invalid()
    if (decimal(result.taskId) === '0') throw invalid()
    if (result.accountId !== null && decimal(result.accountId) === '0') throw invalid()
    if (storyboard(intent.payload.type) && result.accountId === null) throw invalid()
  }
  private validateTask(accepted: ToolAccepted, task: ToolTask, type: string) {
    if (
      !task ||
      task.taskId !== accepted.taskId ||
      task.externalTaskId !== accepted.externalTaskId ||
      (task.sourceTaskId != null && (typeof task.sourceTaskId !== 'string' || !task.sourceTaskId)) ||
      task.actorUserId !== this.actorUserId ||
      task.canvasId !== this.canvasId ||
      task.accountId !== accepted.accountId ||
      task.pricingVersion !== accepted.pricingVersion ||
      !['ACCEPTED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED'].includes(task.status) ||
      !['NOT_REQUIRED', 'UNKNOWN', 'NOT_FOUND', 'RESERVED', 'SETTLED', 'PARTIAL_SETTLED', 'REFUNDED'].includes(task.billingStatus) ||
      typeof task.dispatchStatus !== 'string' ||
      (task.result !== null && (typeof task.result !== 'object' || Array.isArray(task.result))) ||
      (task.failureCode !== null && typeof task.failureCode !== 'string') ||
      (task.deductDetailId !== null && decimal(task.deductDetailId) === '0') ||
      (accepted.accountId === null && (task.billingStatus !== 'NOT_REQUIRED' || task.deductDetailId !== null)) ||
      (accepted.accountId !== null && task.billingStatus === 'NOT_REQUIRED' && !storyboard(type)) ||
      (task.imageTaskId != null && decimal(task.imageTaskId) === '0') ||
      (storyboard(type) &&
        (task.imageTaskId === undefined || (task.billingStatus === 'NOT_REQUIRED' && (task.imageTaskId !== null || task.deductDetailId !== null || task.status === 'SUCCEEDED'))))
    )
      throw invalid()
  }
  private store(record: ToolRecord) {
    try {
      this.storage.setItem(this.prefix + record.intent.commandId, canonicalJson(record))
    } catch {
      throw new CollaborationError('DRAFT_STORAGE_UNAVAILABLE', '无法保存原工具记录，请先释放浏览器存储空间')
    }
  }
}
