import { CollaborationError, decimal, type CommandPayload, type Decimal } from './protocol'

export interface PendingIntent {
  canvasId: Decimal
  actorUserId: Decimal
  commandId: string
  requestHash: string
  payload: CommandPayload
  preparedAt: string
  origin?: { clientId: string; sessionEpoch: Decimal; requestId?: string; sessionId?: string }
}

/** Each graph has one writer. Retain only the information needed to inspect a lost reply. */
export class IntentJournal {
  constructor(private readonly storage: Storage, private readonly key: string) {}

  put(intent: PendingIntent) {
    const pending = this.current()
    if (pending && pending.commandId !== intent.commandId) throw new CollaborationError('COMMAND_PENDING', '上次保存尚未确认')
    const { commandId, requestHash, preparedAt, origin } = intent
    this.storage.setItem(this.key, JSON.stringify({ commandId, requestHash, preparedAt, origin }))
  }

  current(): Pick<PendingIntent, 'commandId' | 'requestHash' | 'origin'> | undefined {
    const raw = this.storage.getItem(this.key)
    if (!raw) return
    const value = JSON.parse(raw)
    if (!value || typeof value.commandId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value.commandId) ||
      typeof value.requestHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.requestHash))
      throw new CollaborationError('DRAFT_DATA_INVALID', '本机保存记录无法识别，已暂停写入')
    if (value.origin) decimal(value.origin.sessionEpoch)
    return value
  }

  remove(commandId: string) {
    if (this.current()?.commandId === commandId) this.storage.removeItem(this.key)
  }
}
