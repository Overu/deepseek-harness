import { canonicalJson, CollaborationError, decimal } from './protocol'
import type { Decimal } from './protocol'

export interface CopyIntent {
  copyRequestId: string
  expectedCanvasVersion: Decimal
  name?: string
}
export interface CopyState {
  copyRequestId: string
  sourceCanvasId: Decimal
  sourceVersion: Decimal
  status: 'PENDING' | 'PROCESSING' | 'RETRY' | 'REVIEW' | 'DONE' | 'FAILED'
  targetCanvasId: Decimal | null
  errorCode: string | null
}
export interface CopyRecord {
  intent: CopyIntent
  result: CopyState | null
}

/** Preserve the original backup intent across reloads and lost replies for the same desktop account. */
export class CanvasCopies {
  private readonly key: string
  private readonly base: string
  constructor(
    readonly canvasId: Decimal,
    actor: Decimal,
    private readonly storage: Storage,
    private readonly request: (path: string, input?: object, method?: 'GET' | 'POST') => Promise<unknown>,
    environment: string,
  ) {
    this.key = `dsh:collaboration:copy:${environment}:${decimal(actor)}:${decimal(canvasId)}`
    this.base = '/copies'
  }
  current(): CopyRecord | null {
    const raw = this.storage.getItem(this.key)
    if (!raw) return null
    try {
      const value = JSON.parse(raw) as CopyRecord
      this.validateIntent(value.intent)
      if (value.result !== null) this.validateResult(value.intent, value.result)
      return value
    } catch {
      throw new CollaborationError('DRAFT_DATA_INVALID', '无法读取原备份记录，请保留浏览器数据并联系支持')
    }
  }
  prepare(version: Decimal, name: string): CopyRecord {
    if (this.current()) throw new CollaborationError('COPY_PENDING', '请先确认原备份结果')
    const intent: CopyIntent = { copyRequestId: crypto.randomUUID(), expectedCanvasVersion: decimal(version), name: name.trim() }
    this.validateIntent(intent)
    const record = { intent, result: null }
    this.store(record)
    return record
  }
  async resolve(record: CopyRecord, retry = false, submitIfAbsent = false): Promise<CopyRecord> {
    this.check(record)
    const at = `${this.base}/${encodeURIComponent(record.intent.copyRequestId)}`
    let result: CopyState
    try {
      result = await this.request(at, undefined, 'GET') as CopyState
    } catch (failure) {
      if (!(failure instanceof CollaborationError) || failure.code !== 'NOT_FOUND' || !submitIfAbsent) throw failure
      // No reply is never a reason to invent a new target or a newer source version.
      result = await this.request(this.base, record.intent) as CopyState
    }
    this.validateResult(record.intent, result)
    if (retry && ['RETRY', 'REVIEW'].includes(result.status)) {
      result = await this.request(`${at}/retry`) as CopyState
      this.validateResult(record.intent, result)
    }
    const latest = this.check(record) // A late response cannot replace another page's new operation.
    if (latest.result && ['DONE', 'FAILED'].includes(latest.result.status)) {
      if (!['DONE', 'FAILED'].includes(result.status)) return latest
      if (
        result.status !== latest.result.status ||
        result.targetCanvasId !== latest.result.targetCanvasId ||
        result.errorCode !== latest.result.errorCode
      )
        throw new CollaborationError('INVALID_PROTOCOL', '备份终态不一致，请保留原结果并联系支持')
    }
    const updated = { intent: record.intent, result }
    this.store(updated)
    return updated
  }
  dismiss(record: CopyRecord) {
    const current = this.check(record)
    if (!current.result || !['DONE', 'FAILED'].includes(current.result.status)) throw new CollaborationError('COPY_RESULT_UNKNOWN', '备份尚未结束，请继续查询原操作')
    this.storage.removeItem(this.key)
  }
  private check(record: CopyRecord): CopyRecord {
    const current = this.current()
    if (!current || canonicalJson(current.intent) !== canonicalJson(record.intent)) throw new CollaborationError('INTENT_CHANGED', '原备份记录已变化，请重新打开查看')
    return current
  }
  private validateIntent(intent: CopyIntent) {
    if (!intent || typeof intent.copyRequestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(intent.copyRequestId)) throw new Error('Invalid copy ID')
    decimal(intent.expectedCanvasVersion)
    if (intent.name !== undefined && (typeof intent.name !== 'string' || !intent.name.trim() || intent.name.length > 255)) throw new Error('副本名称需要 1 到 255 个字符')
  }
  private validateResult(intent: CopyIntent, result: CopyState) {
    if (
      !result || typeof result !== 'object' || result.copyRequestId !== intent.copyRequestId ||
      result.sourceCanvasId !== this.canvasId ||
      result.sourceVersion !== intent.expectedCanvasVersion ||
      !['PENDING', 'PROCESSING', 'RETRY', 'REVIEW', 'DONE', 'FAILED'].includes(result.status) ||
      (result.errorCode !== null && typeof result.errorCode !== 'string') ||
      (result.status === 'DONE' ? !result.targetCanvasId || decimal(result.targetCanvasId) === this.canvasId : result.targetCanvasId !== null)
    )
      throw new CollaborationError('INVALID_PROTOCOL', '备份回执与原操作不一致，请继续查询原编号')
  }
  private store(record: CopyRecord) {
    try {
      this.storage.setItem(this.key, canonicalJson(record))
    } catch {
      throw new CollaborationError('DRAFT_STORAGE_UNAVAILABLE', '无法保存备份记录，请先释放浏览器存储空间')
    }
  }
}

export function copyMessage(result: CopyState): string {
  if (result.status === 'DONE') return '画布和关联素材已备份到你的个人空间。'
  if (result.errorCode === 'INSUFFICIENT_SPACE') return '你的个人空间容量不足，本次未创建副本。释放空间后可重新备份。'
  if (result.errorCode === 'VERSION_CONFLICT') return '原画布已有更新，本次未创建副本。同步后可重新备份。'
  if (result.errorCode === 'FORBIDDEN') return '当前没有备份权限，请联系画布拥有者。'
  if (result.status === 'REVIEW') return '备份需要核对，请联系支持处理后继续原备份。'
  if (result.status === 'FAILED') return '本次未创建副本，请核对画布素材和权限后重新备份。'
  if (result.status === 'RETRY') return '暂时无法完成备份，系统会自动重试，也可以继续原备份。'
  return '正在准备副本和素材，可以关闭此窗口，稍后继续查看。'
}
