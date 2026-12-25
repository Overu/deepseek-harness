import { isPublicLease, type CanvasCollaborationApi } from './transport'
import { CollaborationModel } from './model'
import { CollaborationError, decimal } from './protocol'
import type { CommittedOperation, Decimal, WireEvent } from './protocol'

/** Coalesces missed events into a newest-state read, never a log replay. */
export class CanvasRecovery {
  private inFlight: Promise<void> | null = null
  private disposed = false
  private locksGeneration = 0
  constructor(
    private readonly api: Pick<CanvasCollaborationApi, 'read' | 'locks'>,
    readonly model: CollaborationModel,
    private readonly expectedCanvasId?: Decimal,
  ) {}

  recover = (minimum: Decimal = '0'): Promise<void> => {
    if (this.disposed) return Promise.resolve()
    this.model.expectVersion(minimum)
    if (this.inFlight) return this.inFlight
    this.inFlight = this.readLatest().finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  private async readLatest() {
    for (let attempt = 0; attempt < 8 && !this.disposed; attempt++) {
      const minimum = this.model.getSnapshot().requiredVersion
      let snapshot
      try {
        snapshot = await this.api.read(minimum)
      } catch (error) {
        if (error instanceof CollaborationError && error.code === 'VERSION_NOT_READY') continue
        throw error
      }
      if (this.disposed) return
      if (this.expectedCanvasId !== undefined && snapshot.canvasId !== this.expectedCanvasId) throw new CollaborationError('INVALID_PROTOCOL', '画布响应范围与请求不一致')
      if (this.model.installSnapshot(snapshot)) {
        // This also repairs a lost final node_unlocked notification.
        await this.refreshLocks()
        const state = this.model.getSnapshot()
        if (this.disposed || (state.snapshot && state.snapshot.collaborationVersion === state.requiredVersion)) return
      }
    }
    if (!this.disposed) throw new CollaborationError('VERSION_NOT_READY', '正在等待最新画布，请稍后重试', {}, true)
  }

  async event(event: WireEvent) {
    if (this.disposed || event.canvasId !== this.model.getSnapshot().snapshot?.canvasId) return
    const payload = event.payload
    if (!payload) return
    if (event.type === 'RESYNC_REQUIRED') {
      // A compact watermark replaces an oversized delta. Keep drafts; fetch current state once.
      await this.recover(decimal(payload.latestCommittedVersion))
    } else if (event.type === 'room.ready' || event.type === 'heartbeat.ack') {
      if (event.code && event.code !== 'OK') return
      const version = decimal(payload.latestCommittedVersion)
      if (Array.isArray(payload.locks)) {
        ++this.locksGeneration
        if (!payload.locks.every(isPublicLease)) throw new CollaborationError('INVALID_PROTOCOL', '协同节点锁数据无效')
        this.model.replaceLocks(payload.locks)
      }
      const current = this.model.getSnapshot()
      if (current.sync !== 'ready' || current.snapshot?.collaborationVersion !== version) await this.recover(version)
    } else if (event.type === 'canvas.committed') {
      const version = decimal(payload.committedVersion)
      if (
        !Array.isArray(payload.operations) ||
        !this.model.committed(version, payload.operations as CommittedOperation[])
      )
        await this.recover(version)
    } else if (event.type === 'session_replaced' || event.type === 'session_expired') {
      const current = this.model.getSnapshot().session
      if (
        current &&
        payload.sessionId === current.sessionId &&
        (payload.oldSessionEpoch ?? payload.sessionEpoch) === current.sessionEpoch
      ) {
        this.model.readonly(event.type === 'session_replaced' ? 'replaced' : 'expired')
      }
    } else if (event.type === 'node_locked' || event.type === 'node_unlocked') {
      // Public notifications can be duplicated/reordered; the authoritative list handles both.
      await this.refreshLocks()
    }
  }

  async refreshLocks() {
    const generation = ++this.locksGeneration
    const result = await this.api.locks()
    if (!this.disposed && generation === this.locksGeneration) this.model.replaceLocks(result.locks)
  }

  dispose() {
    this.disposed = true
  }
}
