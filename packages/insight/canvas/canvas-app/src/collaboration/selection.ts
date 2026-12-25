import { CollaborationModel } from './model'
import { CollaborationError } from './protocol'
import type { Decimal, NodeLease } from './protocol'

export interface LeaseChannel {
  acquire(nodeId: string, acquireRequestId: string, transitionId: string): Promise<NodeLease>
  renew(lease: NodeLease): Promise<NodeLease>
  release(lease: NodeLease): Promise<unknown>
}

/** Acquire target -> confirm old save -> release old. A busy target keeps the old lock. */
export class CanvasSelection {
  private busy = false
  private transition: { nodeId: string; requestId: string; transitionId: string } | null = null
  constructor(
    private readonly model: CollaborationModel,
    private readonly channel: LeaseChannel,
    private readonly save: (nodeId: string) => Promise<void>,
    private readonly retained: (lease: NodeLease) => boolean = () => false,
  ) {}

  get transitioning() {
    return this.busy || !!this.transition
  }

  async select(nodeId: string): Promise<void> {
    if (this.busy) throw new CollaborationError('SELECTION_IN_PROGRESS', '正在切换编辑节点')
    const initial = this.model.getSnapshot()
    if (initial.edit !== 'active' || initial.sync !== 'ready' || !initial.session) throw new CollaborationError('READ_ONLY', '当前画布不可编辑')
    if (initial.selectedNodeId === nodeId && initial.ownedLeases[nodeId]) return
    this.busy = true
    const identity = initial.session
    const requireOriginalSession = () => {
      const current = this.model.getSnapshot()
      if (
        !current.session ||
        current.session.sessionId !== identity.sessionId ||
        current.session.sessionEpoch !== identity.sessionEpoch ||
        current.session.connectionId !== identity.connectionId ||
        current.edit !== 'active' ||
        current.sync !== 'ready'
      ) {
        throw new CollaborationError('SESSION_REPLACED', '编辑会话已变化，草稿已保留')
      }
    }
    // Reuse acquisition identity after a lost reply; never abandon a possibly granted lock.
    if (this.transition && this.transition.nodeId !== nodeId) {
      this.busy = false
      throw new CollaborationError('LOCK_RESULT_UNKNOWN', '请先确认上次节点切换的结果')
    }
    this.transition ??= { nodeId, requestId: crypto.randomUUID(), transitionId: crypto.randomUUID() }
    let target: NodeLease | undefined
    try {
      target = await this.channel.acquire(nodeId, this.transition.requestId, this.transition.transitionId)
      this.transition = null
      requireOriginalSession()
      this.model.rememberLease(target)
      const current = this.model.getSnapshot()
      const previous = initial.selectedNodeId ? current.ownedLeases[initial.selectedNodeId] : undefined
      if (previous) {
        await this.save(previous.nodeId)
        requireOriginalSession()
        // Saving can outlive the target's 15-second lease. Never release the old node first.
        target = await this.channel.renew(target)
        requireOriginalSession()
        if (!this.retained(previous)) {
          await this.channel.release(previous)
          this.model.forgetLease(previous.nodeId, previous.lockEpoch)
        }
      }
      requireOriginalSession()
      this.model.selectGranted(target)
    } catch (error) {
      if (error instanceof CollaborationError && ['NODE_LOCKED', 'LOCK_EXPIRED', 'SESSION_REPLACED', 'SESSION_EXPIRED'].includes(error.code)) this.transition = null
      if (target) {
        // A failed old save preserves the old editor and releases only the newly acquired target.
        try {
          await this.channel.release(target)
        } catch {
          /* Server lease expiry is the fallback. */
        }
        this.model.forgetLease(target.nodeId, target.lockEpoch)
      }
      throw error
    } finally {
      this.busy = false
    }
  }

  /** Resume rotates connection_id and invalidates every old acquisition request. */
  connectionChanged() {
    this.transition = null
  }

  async clear(): Promise<void> {
    const state = this.model.getSnapshot()
    const lease = state.selectedNodeId ? state.ownedLeases[state.selectedNodeId] : undefined
    if (!lease) return
    await this.save(lease.nodeId)
    if (this.retained(lease)) return this.model.clearSelection(lease.nodeId)
    await this.channel.release(lease)
    this.model.forgetLease(lease.nodeId, lease.lockEpoch)
  }
}

export const leaseCredential = (lease: NodeLease): { nodeId: string; token: string; lockEpoch: Decimal } => ({
  nodeId: lease.nodeId,
  token: lease.token,
  lockEpoch: lease.lockEpoch,
})
