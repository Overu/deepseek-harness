import { canonicalJson, CollaborationError, commandHash, decimal, MAX_CANVAS_COMMAND_OPERATIONS, normalizeCommand } from './protocol'
import type { CanvasCollaborationApi } from './transport'
import type { IntentJournal, PendingIntent } from './journal'
import type { CommandPayload, CommandRequest, CommandResult, CommitReceipt, Decimal } from './protocol'

// These graph POST errors reject the transaction before a mutation can commit.
const rejectedCommands = new Set([
  'INVALID_ARGUMENT',
  'FIELD_NOT_WRITABLE',
  'VERSION_CONFLICT',
  'NODE_VERSION_CONFLICT',
  'EDGE_VERSION_CONFLICT',
  'GROUP_CLOSURE_CHANGED',
  'NODE_LOCKED',
  'LOCK_NOT_OWNED',
  'LOCK_EXPIRED',
  'SESSION_REPLACED',
  'SESSION_EXPIRED',
  'UNDO_CONFLICT',
  'COMMAND_CANCELLED',
  'EDGE_ALREADY_EXISTS',
  'BATCH_LIMIT_EXCEEDED',
  'NODE_ALREADY_EXISTS',
  'NODE_NOT_FOUND',
  'NOT_FOUND',
  'FORBIDDEN',
  'NODE_RUNNING',
  'OCR_RESULT_CHANGED',
  'TOOL_INPUT_CHANGED',
])

/** Commands are never automatically replayed after a new connection or takeover. */
export class CanvasCommands {
  constructor(
    private readonly canvasId: Decimal,
    private readonly actorUserId: Decimal,
    private readonly api: Pick<CanvasCollaborationApi, 'command' | 'commandResult' | 'cancel'>,
    private readonly journal: IntentJournal,
    private readonly recover: (version: Decimal) => Promise<void>,
    private readonly hash = commandHash,
    private readonly project?: (receipt: CommitReceipt) => void,
  ) {}

  async prepare(input: Pick<CommandPayload, 'baseVersion' | 'operations'> & Partial<CommandPayload>, origin?: PendingIntent['origin']): Promise<PendingIntent> {
    if (input.operations.length > MAX_CANVAS_COMMAND_OPERATIONS) {
      throw new CollaborationError('BATCH_LIMIT_EXCEEDED', `单次最多保存 ${MAX_CANVAS_COMMAND_OPERATIONS} 项画布操作，请减少本次操作范围`)
    }
    const payload = JSON.parse(canonicalJson(normalizeCommand(input))) as CommandPayload
    const intent = {
      origin,
      canvasId: this.canvasId,
      actorUserId: this.actorUserId,
      commandId: crypto.randomUUID(),
      payload,
      requestHash: await this.hash(this.canvasId, this.actorUserId, payload),
      preparedAt: new Date().toISOString(),
    }
    this.journal.put(intent)
    return intent
  }

  async send(
    intent: PendingIntent,
    credentials: Pick<CommandRequest, 'sessionId' | 'sessionEpoch' | 'connectionId' | 'lockTokens'>,
    assertWritable?: () => void,
  ): Promise<CommitReceipt> {
    await this.requireOriginalIntent(intent)
    // Persist before dispatch. A transport failure leaves the same original intent for inspection.
    this.journal.put(intent)
    // Cancellable document imports may lose their page while preparing the new command hash.
    if (assertWritable) {
      try {
        assertWritable()
      } catch (error) {
        this.journal.remove(intent.commandId)
        throw error
      }
    }
    let result: CommitReceipt
    try {
      result = await this.api.command({ ...intent.payload, ...credentials, commandId: intent.commandId })
    } catch (error) {
      if (error instanceof CollaborationError && !error.retryable && rejectedCommands.has(error.code)) this.journal.remove(intent.commandId)
      throw error
    }
    await this.confirm(intent.commandId, result)
    return result
  }

  async inspect(commandId: string, assertCurrent?: () => void): Promise<CommandResult> {
    const result = await this.api.commandResult(commandId)
    assertCurrent?.()
    return this.settle(commandId, result, assertCurrent)
  }

  async cancel(intent: Pick<PendingIntent, 'commandId' | 'requestHash'>, assertCurrent?: () => void): Promise<CommandResult> {
    const pending = this.journal.current()
    if (intent.commandId !== pending?.commandId || intent.requestHash !== pending.requestHash)
      throw new CollaborationError('INTENT_CHANGED', '待核对的保存记录已变化')
    assertCurrent?.()
    const result = await this.api.cancel(intent.commandId, intent.requestHash)
    assertCurrent?.()
    return this.settle(intent.commandId, result, assertCurrent)
  }

  private async settle(commandId: string, result: CommandResult, assertCurrent?: () => void) {
    if (result.commandId !== commandId) throw new CollaborationError('INVALID_PROTOCOL', '保存回执与命令不匹配')
    if (result.resultStatus === 'RESULT_EXPIRED') await this.confirmExpired(commandId, result, assertCurrent)
    else if (result.status === 'COMMITTED' && result.result) await this.confirm(commandId, result.result, assertCurrent)
    else if (result.status === 'CANCELLED' && result.result == null) this.journal.remove(commandId)
    else if (result.status !== 'NOT_FOUND' || result.result != null) throw new CollaborationError('INVALID_PROTOCOL', '无法识别保存回执')
    return result
  }

  private async requireOriginalIntent(intent: PendingIntent) {
    if (
      intent.canvasId !== this.canvasId ||
      intent.actorUserId !== this.actorUserId ||
      (await this.hash(this.canvasId, this.actorUserId, intent.payload)) !== intent.requestHash
    ) {
      throw new CollaborationError('INTENT_CHANGED', '命令内容已变化，请保留原命令后重新编辑')
    }
  }

  private async confirm(commandId: string, receipt: CommitReceipt, assertCurrent?: () => void) {
    if (receipt.commandId !== commandId) throw new CollaborationError('INVALID_PROTOCOL', '保存回执与命令不匹配')
    this.project?.(receipt)
    // Even a committed receipt stays on disk until the authoritative graph includes it.
    await this.recover(receipt.committedVersion)
    assertCurrent?.()
    this.journal.remove(commandId)
  }

  private async confirmExpired(commandId: string, result: CommandResult, assertCurrent?: () => void) {
    if (result.commandId !== commandId || result.status !== 'COMMITTED' || result.result != null || result.committedVersion == null)
      throw new CollaborationError('INVALID_PROTOCOL', '过期回执与原命令不匹配，请保留原操作')
    await this.recover(decimal(result.committedVersion))
    assertCurrent?.()
    // Only an authoritative latest read clears the pending intent. Drafts still require review.
    this.journal.remove(commandId)
  }
}
