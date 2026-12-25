import type { CanvasCollaborationApi } from './transport'
import { CollaborationModel } from './model'
import { CollaborationError, decimal } from './protocol'
import type { Decimal, EditingSession } from './protocol'
type SessionResumeInput = Parameters<CanvasCollaborationApi['resume']>[0]

type OpenInput = { clientId: string; requestId: string; takeover?: boolean; expectedSessionEpoch?: Decimal }

export class CanvasSessions {
  private pendingOpen: OpenInput | null = null
  private pendingResume: SessionResumeInput | null = null
  private reloadResume: SessionResumeInput | null = null
  private inFlight: Promise<EditingSession | null> | null = null
  constructor(
    private readonly api: Pick<CanvasCollaborationApi, 'createSession' | 'resume'>,
    private readonly model: CollaborationModel,
    private activeClientId: string = crypto.randomUUID(),
  ) {}

  get clientId() {
    return this.activeClientId
  }

  restoreOnReload(input: SessionResumeInput) {
    this.activeClientId = input.clientId
    this.reloadResume = input
  }

  async open(canTakeOver?: () => boolean): Promise<EditingSession | null> {
    if (this.reloadResume) {
      try {
        const restored = await this.resumeSession(this.reloadResume)
        this.reloadResume = null
        return restored
      } catch (error) {
        if (!(error instanceof CollaborationError) || !['SESSION_EXPIRED', 'SESSION_REPLACED'].includes(error.code)) throw error
        this.reloadResume = null
      }
    }
    const retryTakeover = this.pendingOpen?.takeover === true && canTakeOver?.() === true
    return this.openSession(retryTakeover, canTakeOver)
  }

  /** 用户主动选择接管时，沿用当前占用会话的版本。 */
  takeOver(): Promise<EditingSession | null> {
    if (!this.model.getSnapshot().takeoverEpoch) return Promise.reject(new CollaborationError('TAKEOVER_NOT_CONFIRMED', '请先确认当前编辑会话'))
    return this.openSession(true)
  }

  private openSession(takeover: boolean, canTakeOver?: () => boolean): Promise<EditingSession | null> {
    if (this.inFlight) return this.inFlight
    if (this.pendingOpen && !!this.pendingOpen.takeover !== takeover) {
      return Promise.reject(new CollaborationError('SESSION_RESULT_UNKNOWN', '请先确认上次打开画布的结果'))
    }
    this.pendingOpen ??= {
      clientId: this.clientId,
      requestId: crypto.randomUUID(),
      ...(takeover
        ? {
          takeover: true,
          expectedSessionEpoch: decimal(this.model.getSnapshot().takeoverEpoch),
        }
        : {}),
    }
    this.model.opening()
    this.inFlight = this.submitOpen(this.pendingOpen, canTakeOver).finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  private async submitOpen(input: OpenInput, canTakeOver?: () => boolean): Promise<EditingSession | null> {
    try {
      const result = await this.api.createSession(input)
      decimal(result.actorUserId)
      decimal(result.sessionEpoch)
      this.requireActor(result)
      this.model.sessionActive(result)
      this.pendingOpen = null
      this.pendingResume = null
      return result
    } catch (error) {
      if (error instanceof CollaborationError && error.code === 'TAKEOVER_REQUIRED') {
        this.pendingOpen = null
        const epoch = decimal(error.details.currentSessionEpoch)
        if (!input.takeover && canTakeOver?.()) {
          // 接管沿用本次冲突的 epoch，等待期间保持 opening，避免新页闪现失效提示。
          this.pendingOpen = { clientId: input.clientId, requestId: crypto.randomUUID(), takeover: true, expectedSessionEpoch: epoch }
          return this.submitOpen(this.pendingOpen, canTakeOver)
        }
        this.model.takeoverRequired(epoch)
        return null
      }
      if (error instanceof CollaborationError && (error.code === 'SESSION_REPLACED' || (input.takeover && error.code === 'SESSION_CHANGED'))) {
        this.pendingOpen = null
        this.model.readonly('replaced')
        return null
      }
      if (error instanceof CollaborationError && !error.retryable) this.pendingOpen = null
      if (input.takeover && input.expectedSessionEpoch && this.pendingOpen) {
        // A lost reply only permits an explicit retry of this epoch and request.
        this.model.takeoverRequired(input.expectedSessionEpoch)
      } else if (!canTakeOver || !this.pendingOpen) this.model.readonly('readonly')
      throw error
    }
  }

  resume(): Promise<EditingSession | null> {
    if (this.inFlight) return this.inFlight
    const current = this.model.getSnapshot().session
    if (!current) return Promise.reject(new CollaborationError('SESSION_EXPIRED', '需要重新开启编辑会话'))
    this.pendingResume ??= {
      clientId: this.clientId,
      requestId: crypto.randomUUID(),
      sessionId: current.sessionId,
      sessionEpoch: current.sessionEpoch,
    }
    return this.resumeSession(this.pendingResume)
  }

  private resumeSession(input: SessionResumeInput) {
    if (this.inFlight) return this.inFlight
    const reloading = !this.model.getSnapshot().session
    if (reloading) this.model.opening()
    else this.model.disconnected()
    this.inFlight = this.api
      .resume(input)
      .then((result) => {
        decimal(result.actorUserId)
        decimal(result.sessionEpoch)
        this.requireActor(result)
        if (result.sessionId !== input.sessionId || result.sessionEpoch !== input.sessionEpoch) {
          throw new CollaborationError('INVALID_PROTOCOL', '恢复的编辑会话与原会话不一致')
        }
        this.model.sessionActive(result)
        this.pendingResume = null
        return result
      })
      .catch((error) => {
        if (error instanceof CollaborationError && ['SESSION_REPLACED', 'SESSION_EXPIRED', 'ACTOR_CHANGED'].includes(error.code)) {
          this.pendingResume = null
          this.model.readonly(error.code === 'SESSION_REPLACED' ? 'replaced' : error.code === 'ACTOR_CHANGED' ? 'readonly' : 'expired')
        } else if (reloading) {
          this.model.readonly()
        }
        throw error
      })
      .finally(() => {
        this.inFlight = null
      })
    return this.inFlight
  }

  private requireActor(result: EditingSession) {
    const bound = this.model.getSnapshot().snapshot
    if (bound && result.actorUserId !== bound.actorUserId) throw new CollaborationError('ACTOR_CHANGED', '登录用户已变化，请重新打开画布')
  }
}
