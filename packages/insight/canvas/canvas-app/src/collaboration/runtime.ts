import { isTrustedCanvasVersion } from '../canvas-initialization'
import { createAgentProcesses, type AgentProcessRuntime } from '../agent-process-collaboration'
import { CanvasAgentError, MAX_CONTENT_LENGTH, type NodeChanges, type SaveReceipt } from '../../../src/shared/canvas-agent-protocol'
import type { ToolLease, SpecialistEditors } from './specialty'
import { createStoryboardRuns } from './storyboardRuns'
import { toolPending } from './toolRuns'
import { prepareLayer } from './pictureRun'
import { createVideoClipExport } from './videoClipRecovery'
import { createNativeToolRuns } from './nativeToolRun'
import { createLocalToolExport } from './localToolExport'
import { createVideoProcessing } from './videoProcessing'
import { groupRunsFor } from './groupRuns'
import { editableTool, editableMedia, planMaterialChange, sizeMaterial, type ModelCatalog } from './nativeMedia'
import { ParameterQueue } from './parameterQueue'
import { graphGesture } from './graphGesture'
import { NativeGraphHistory, type HistoryDirection } from './nativeHistory'
import { findCanvasNode, groupRevisions, protectEdgeEndpoints, protectToolInputs } from './graph'
import { sizeResultSelection } from './nativeResults'
import { planGraphAction, type GraphAction } from './graphActions'
import { createGeneration } from './generation'
import type { createCanvasRunTracker } from '../canvas-run-tracker'
import { CanvasCommands } from './commands'
import { CollaborationModel } from './model'
import { CanvasRecovery } from './recovery'
import { CanvasSelection, leaseCredential } from './selection'
import { CanvasSessions } from './sessions'
import { IntentJournal } from './journal'
import { conflict, editableText, planNativeGraph, nodeDependencies } from './nativeGraph'
import { CollaborationError, decimal, type CanvasSnapshot, type CommandPayload, type EditOperation, type CommitReceipt, type NodeLease, type SessionIdentity, type WireEvent } from './protocol'
import type { CanvasCollaborationApi, CanvasTransport } from './transport'
import { CanvasPresence } from './presence'
import { unavailablePeople } from './people'
import type { CollaborationGraph, CollaborationHistory, CollaborationView, CollaborationViewState, GraphGesture, NodeOccupant } from './view'

type Channel = Pick<CanvasTransport, 'connect' | 'isReady' | 'close' | 'rpc'>
export interface CanvasConnector {
  createCanvasApi(id: string): CanvasCollaborationApi
  createChannel(id: string, event: (frame: WireEvent) => void, disconnect: () => void, actor: string): Channel
}

interface RuntimeOwner {
  tracker: ReturnType<typeof createCanvasRunTracker>
  balance(): void
  active(): boolean
  requireTool(type: string): void
  catalog(): ModelCatalog
  update(snapshot: CanvasSnapshot): void
  notify(): void
  refreshMembership(): void
  revoke(forbidden: boolean): void
}
const expired = (error: unknown): error is CollaborationError => error instanceof CollaborationError && ['SESSION_EXPIRED', 'SESSION_REPLACED'].includes(error.code)
const revoked = (error: unknown) => error instanceof CollaborationError &&
  ['FORBIDDEN', 'USER_SESSION_EXPIRED', 'USER_NOT_LOGIN', 'AUTH_REQUIRED', 'ACTOR_CHANGED', 'UNAUTHENTICATED'].includes(error.code)

export function requireSnapshot(snapshot: CanvasSnapshot, api: CanvasCollaborationApi, canvasId: string) {
  if (snapshot.canvasId !== canvasId || snapshot.actorUserId !== api.identity().userId ||
    snapshot.isOwner !== (snapshot.actorUserId === snapshot.ownerUserId)) throw new CollaborationError('ACTOR_CHANGED', '请重新确认桌面画布账号')
  if (!snapshot.permissions.canRead) throw new CollaborationError('FORBIDDEN', '当前账号没有画布访问权限')
  if (typeof snapshot.collaborationActive !== 'boolean' ||
    (snapshot.writeProtocol === 'LEGACY' && (!snapshot.isOwner || snapshot.collaborationActive)))
    throw new CollaborationError('INVALID_PROTOCOL', '画布写入协议尚未确认')
}

/** One copy of baseline collaboration state per resident desktop context. */
export function createCollaboration(api: CanvasCollaborationApi, connector: CanvasConnector, initial: CanvasSnapshot, owner: RuntimeOwner) {
  const { canvasId, actorUserId } = initial
  const model = new CollaborationModel()
  const history = new NativeGraphHistory()
  const historyConfirmations = new Map<string, (receipt: CommitReceipt) => void>()
  const state = model.getSnapshot
  model.installSnapshot(initial)
  const sessions = new CanvasSessions(api, model)
  const key = `dsh:collaboration:v1:${api.identity().environment}:${actorUserId}:${canvasId}`
  const storage = window.localStorage
  const copies = api.copies?.(storage)
  let backupInFlight = false
  const journal = new IntentJournal(storage, key + ':pending')
  const createRecovery = () => new CanvasRecovery({
    async read(minimum) {
      const snapshot = await api.read(minimum)
      requireSnapshot(snapshot, api, canvasId)
      if (snapshot.writeProtocol !== 'COLLAB') throw new CollaborationError('READ_ONLY', '编辑协议已切换，请重新打开画布')
      return snapshot
    },
    locks: () => api.locks(),
  }, model, canvasId)
  let recovery = createRecovery()
  let stopped = false
  let handingOff = false
  let leaveUncertain = false
  let leaveChecking = false
  let online = false
  let connecting: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let probing: number | undefined
  let retryCount = 0
  let renewing: number | undefined
  let saving = false
  let autoSave: ReturnType<typeof setTimeout> | undefined
  let edited: string | undefined
  let writing: string | undefined
  let textSave: Promise<void> | undefined
  let parameters: ParameterQueue | undefined
  let parameterError: string | undefined
  let parameterDraft: string | undefined
  const parameterKey = key + ':parameters'
  const reviewParameters = '节点修改未获确认。请在「协作」中复制参数草稿，核对画布后放弃草稿。'
  function persistParameters(draft?: string) {
    try {
      if (draft === undefined) storage.removeItem(parameterKey)
      else storage.setItem(parameterKey, draft)
    } catch {
      message = draft === undefined ? '本机参数草稿清理失败，重开时请核对' : '参数草稿仅保存在当前窗口，请在退出前另行保留'
    }
  }
  let detaching = false
  let releaseRequested = false
  let lastTextCommit: { id: string; version: string } | undefined
  let viewGeneration = 0
  const gestures = new Set<GraphGesture>()
  function invalidateGestures() {
    viewGeneration++
    for (const gesture of gestures) gesture.cancel()
  }
  let inspecting: Promise<void> | undefined
  let busy = false
  let message: string | undefined
  // Only interaction with the same grant counts towards the server's idle timeout.
  const activity = new Map<string, NodeLease>()
  function recordActivity(id: string) {
    const grant = state().ownedLeases[id]
    if (grant) activity.set(id, grant)
  }
  let serial = 0
  // An action can upgrade a subscription to an editor, but cannot span a disconnect.
  let lastDisconnect = 0
  let projected = initial
  let presence: CanvasPresence | undefined
  const inactiveView = {
    actorUserId, isOwner: initial.isOwner, connected: false, synchronized: false,
    people: unavailablePeople(),
    occupancy: new Map<string, NodeOccupant>(),
    canEdit: false,
    canDraft: false,
    hasDraft: false,
    conflict: false,
    saving: false,
    locked: false,
  }
  let viewState: CollaborationViewState = { ...inactiveView, status: 'connecting' }
  const listeners = new Set<() => void>()
  const reads = new Map<string, { version: string; targets: Map<string, string> }>()
  const channel = connector.createChannel(canvasId, (event) => {
    if (stopped) return
    const generation = serial
    void receive(event, generation).catch((error) => {
      if (generation === serial) disconnect(error)
    })
  }, () => disconnect(), actorUserId)
  const commands = new CanvasCommands(canvasId, actorUserId, api, journal, version => recovery.recover(version))
  async function acquire(nodeId: string, acquireRequestId: string, transitionId: string) {
    const result = await channel.rpc('lock.acquire', { nodeId, acquireRequestId, transitionId }, acquireRequestId)
    if (result.nodeId !== nodeId || result.holderSessionId !== state().session?.sessionId ||
        typeof result.token !== 'string' || !result.token || typeof result.expiresAt !== 'string')
      throw new CollaborationError('INVALID_PROTOCOL', '未取得有效的节点锁')
    return {
      nodeId,
      holderSessionId: String(result.holderSessionId),
      token: result.token,
      lockEpoch: decimal(result.lockEpoch),
      expiresAt: result.expiresAt,
    }
  }
  // Execution keeps the lease across selection changes until the workflow appears in the graph.
  const reserved = new Map<string, NodeLease>()
  const retained = (lease: NodeLease) => reserved.get(lease.nodeId)?.token === lease.token &&
    reserved.get(lease.nodeId)?.lockEpoch === lease.lockEpoch
  const selection = new CanvasSelection(model, {
    acquire,
    renew: lease => renew(lease, false),
    release: lease => channel.rpc('lock.release', leaseCredential(lease)),
  }, async (id) => {
    if (edited === id) await drainDraft(id)
  }, retained)

  function assertLive() {
    if (stopped || handingOff || !owner.active()) throw new CollaborationError('READ_ONLY', '当前画布已失去编辑权限')
  }
  const ready = () => !stopped && online && channel.isReady() && state().sync === 'ready'
  const permitted = () => owner.active() && state().snapshot?.permissions.canEdit === true
  const canEdit = () => ready() && permitted() && !journal.current() && parameterDraft === undefined
  function cancelAutoSave() {
    clearTimeout(autoSave)
    edited = undefined
  }
  function canDraft(id: string) {
    const current = state()
    if (reserved.has(id) || stopped || releaseRequested || !online || !channel.isReady() || !permitted() || current.selectedNodeId !== id ||
      !current.ownedLeases[id] || current.session?.sessionId !== current.ownedLeases[id].holderSessionId) return false
    // Our own commit can arrive over the socket before its HTTP receipt.
    return writing === id || (!busy && canEdit() && !current.drafts[id]?.conflict)
  }
  let pendingTools = new Set<string>()
  function publish() {
    if (stopped) return
    const current = state()
    if (current.snapshot && current.snapshot !== projected) {
      const graphChanged =
        current.snapshot.graph !== projected.graph ||
        current.snapshot.name !== projected.name ||
        current.snapshot.collaborationVersion !== projected.collaborationVersion
      projected = current.snapshot
      if (graphChanged) owner.update(projected)
    }
    const draft = Object.values(current.drafts)[0]
    const selectedId = draft?.nodeId ?? current.selectedNodeId ?? undefined
    const content = draft ? draft.patch.data : projected.graph.nodes.find(node => node.id === selectedId)?.data
    const text = content && typeof content === 'object' && !Array.isArray(content) ? content.value : ''
    const locked = !!selectedId && !!current.ownedLeases[selectedId]
    if (edited && !current.ownedLeases[edited]) cancelAutoSave()
    const connected = online && channel.isReady()
    const caughtUp = ready() && !journal.current()
    const people = presence?.snapshot ?? inactiveView.people
    const occupancy = new Map<string, NodeOccupant>()
    if (connected) {
      const names = new Map(people.items.map(person => [person.userId, person.displayName]))
      for (const lease of Object.values(current.leases)) {
        const { nodeId, holderUserId: userId } = lease
        const local = current.ownedLeases[nodeId]
        const owned = local?.lockEpoch === lease.lockEpoch && local.holderSessionId === lease.holderSessionId
        const displayName = lease.holderDisplayName?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) || names.get(userId)
        const previous = viewState.occupancy.get(nodeId)
        occupancy.set(nodeId, previous?.userId === userId && previous.owned === owned && previous.displayName === displayName
          ? previous : { userId, displayName, owned })
      }
    }
    viewState = {
      takeoverAvailable: !busy && caughtUp && permitted() && current.edit === 'takeover-required',
      takeoverEpoch: current.takeoverEpoch ?? undefined,
      backupPermitted: !projected.isOwner && projected.permissions.canBackup === true,
      backupAvailable:
        !!copies &&
        !current.snapshot?.isOwner &&
        current.snapshot?.permissions.canBackup === true &&
        caughtUp &&
        !busy &&
        !saving &&
        !edited &&
        !parameters &&
        parameterDraft === undefined &&
        Object.keys(current.drafts).length === 0 &&
        pendingTools.size === 0,
      leaveUncertain,
      connected, synchronized: caughtUp && !saving && !draft && !parameters && parameterDraft === undefined,
      pendingTools,
      nativePending: parameters?.id,
      parameterError,
      parameterDraft,
      actorUserId,
      isOwner: projected.isOwner,
      collaborationActive: projected.collaborationActive,
      people,
      occupancy,
      status: ready() ? 'ready' : connecting || !message ? 'connecting' : 'offline',
      canEdit: !busy && caughtUp && permitted() && !draft?.conflict && parameterDraft === undefined, selectedId, draft: typeof text === 'string' ? text : '', saving, locked,
      canExecute: !busy && generation.canExecute(), runs: generation.displays(),
      canDraft: !!selectedId && canDraft(selectedId), hasDraft: !!draft, conflict: !!draft?.conflict && writing !== selectedId,
      message: draft?.conflict && writing !== selectedId ? '其他编辑已改变此节点。请复制保留草稿，放弃草稿后重新读取。' : message,
    }
    owner.notify()
    listeners.forEach(listener => listener())
  }
  // Temporary execution locks must not change the editor selection or the conversation's attachments.
  async function reserve(ids: string[], session: SessionIdentity, check: () => void) {
    const held: NodeLease[] = []
    const verify = () => {
      if (
        session !== state().session ||
        held.some(
          token =>
            state().ownedLeases[token.nodeId]?.lockEpoch !== token.lockEpoch ||
            state().ownedLeases[token.nodeId]?.token !== token.token,
        )
      )
        throw conflict()
    }
    const release = async () => {
      for (const token of held) {
        if (!retained(token)) continue
        reserved.delete(token.nodeId)
        if (session !== state().session || token.lockEpoch !== state().ownedLeases[token.nodeId]?.lockEpoch ||
          state().selectedNodeId === token.nodeId) continue
        try { await channel.rpc('lock.release', leaseCredential(token)) }
        catch (error) {
          if (session === state().session && !(error instanceof CollaborationError && ['LOCK_EXPIRED', 'LOCK_NOT_OWNED'].includes(error.code))) disconnect(error)
        }
        if (session === state().session) model.forgetLease(token.nodeId, token.lockEpoch)
      }
    }
    try {
      for (const id of [...ids].sort()) {
        check()
        verify()
        let token = state().ownedLeases[id]
        if (!token) {
          token = await acquire(id, crypto.randomUUID(), crypto.randomUUID())
          if (session !== state().session) throw conflict()
          model.rememberLease(token)
        }
        held.push(token)
        reserved.set(id, token)
      }
      return { verify, release }
    } catch (error) {
      await release()
      throw error
    }
  }

  const generation = createGeneration(api.runs?.(storage), storage, key + ':workflow:', {
    state,
    canEdit,
    reserve,
    balance: owner.balance,
    viewStamp: () => viewGeneration,
    tracker: owner.tracker,
    exclusive,
    editor: ensureEditor,
    notify: publish,
    catalog: owner.catalog,
    async commitFormal(action, version, check) {
      const { sourceId } = action
      const token = state().ownedLeases[sourceId]
      const identity = state().session
      const stamp = viewGeneration
      const verify = () => {
        check()
        if (!token || !identity || state().session !== identity || projected.collaborationVersion !== version ||
          state().selectedNodeId !== sourceId || state().ownedLeases[sourceId]?.token !== token.token ||
          !projected.permissions.canExecute || !ready() || stamp !== viewGeneration || releaseRequested) throw conflict()
      }
      return exclusive(async () => {
        draftBusy()
        verify()
        if (!identity || !token || !canEdit()) throw conflict()
        const operations = protectEdgeEndpoints(projected, planGraphAction(projected, action, owner.catalog()))
        for (const op of operations) if (op.type === 'createNode') await sizeMaterial(op)
        verify()
        const result = await commit({ operations, baseVersion: version, lockMode: 'ATOMIC_EPHEMERAL',
          expectedNodeRevisions: { ...groupRevisions(projected, operations), [sourceId]: projected.nodeRevisions[sourceId] } },
        identity, [token], verify)
        return result.committedVersion
      })
    },
    active: () => !stopped && owner.active(),
    connected: () => ready() && owner.active(),
    refresh: () => recovery.recover(),
    onError(error) {
      if (stopped) return
      if (revoked(error) || expired(error)) disconnect(error)
      else if (error instanceof CollaborationError && error.code === 'DRAFT_STORAGE_UNAVAILABLE') message = error.message
    },
  })
  function generationFor(assertView: () => void) {
    return generation.forView(() => {
      assertView()
      if (releaseRequested) throw conflict()
    })
  }
  const tools = api.tools?.(storage)
  function notifyTools() {
    pendingTools = new Set(tools?.records().filter(item => toolPending(item)).map(item => item.intent.payload.nodeId))
    publish()
  }
  const toolResident = {
    connected: () => ready() && owner.active(), notify: notifyTools, balance: owner.balance, recover: () => recovery.recover(),
  }
  const requireProcessRead: AgentProcessRuntime['requireRead'] = (version, sessionId, ids, check) => {
    assertLive()
    check()
    draftBusy()
    const proof = reads.get(sessionId)
    if (!canEdit() || parameters || !projected.permissions.canExecute || !proof || version !== projected.collaborationVersion ||
      proof.version !== version ||
      ids.some(id => !proof.targets.has(id) || proof.targets.get(id) !== nodeDependencies(projected, id))
    )
      throw conflict()
    if (ids.some((id) => {
      const current = state()
      const lease = current.ownedLeases[id]
      return lease && !reserved.has(id) &&
        (current.selectedNodeId !== id || lease.holderSessionId !== current.session?.sessionId)
    })) throw new CanvasAgentError('NODE_BUSY', '节点正在编辑，请稍后重试')
  }
  const agentProcesses = createAgentProcesses(tools, {
    snapshot: () => projected, catalog: owner.catalog, tracker: owner.tracker, storage, prefix: key + ':agent-process:',
    active: toolResident.connected, notify: notifyTools, balance: owner.balance, recover: toolResident.recover,
    requireRead: requireProcessRead,
    async resolveGraph(commandId) {
      assertLive()
      // Only the original journal entry has the request hash needed to cancel a late POST.
      if (journal.current()?.commandId === commandId) await inspect()
      if (journal.current()?.commandId === commandId) return 'UNKNOWN'
      const receipt = await api.commandResult(commandId)
      assertLive()
      if (receipt.commandId !== commandId) throw conflict()
      return receipt.status === 'COMMITTED' || receipt.status === 'CANCELLED' ? receipt.status : 'UNKNOWN'
    },
    async commit(operations, version, sessionId, requestId, check) {
      for (const op of operations) {
        if (op.type === 'createNode' && op.nodeType.endsWith('Tool')) owner.requireTool(op.nodeType)
      }
      const result = await exclusive(() => agentCommand(version, sessionId, check, undefined, requestId, operations))
      return result.version
    },
    async execute(ids, version, sessionId, check, action) {
      return exclusive(async () => {
        const verify = () => requireProcessRead(version, sessionId, ids, check)
        verify()
        if (ids.some(id => reserved.has(id))) throw conflict()
        const identity = await ensureEditor()
        verify()
        const held = await reserve([...new Set(ids)], identity, verify)
        try {
          const validate = () => { held.verify(); verify() }
          validate()
          return await action(identity, validate)
        } finally { await held.release() }
      })
    },
  })
  const processing = createVideoProcessing(tools, toolResident)
  const nativeRuns = createNativeToolRuns(tools, toolResident, agentProcesses.submittingNodes)
  const storyboardRuns = createStoryboardRuns(tools, toolResident)
  function pollGeneration() {
    void storyboardRuns.refresh().catch(reportToolError)
    void nativeRuns.refresh().then(() => agentProcesses.refresh()).catch(reportToolError)
    void generation.refresh().catch(disconnectCurrent())
    void processing.refresh().catch(reportToolError)
  }
  function reportToolError(error: unknown) {
    if (stopped) return
    if (revoked(error) || expired(error)) return disconnect(error)
    message = '工具执行结果尚未确认，请查询原任务'
    try { notifyTools() } catch (failure) {
      if (!(failure instanceof CollaborationError)) throw failure
      message = failure.message
      publish()
    }
  }
  const unsubscribe = model.subscribe(() => {
    for (const [id, grant] of activity) {
      const current = state().ownedLeases[id]
      if (current?.token !== grant.token || current.lockEpoch !== grant.lockEpoch) activity.delete(id)
    }
    publish()
  })
  function stop() {
    if (stopped) return
    stopped = true
    parameters?.cancel()
    parameters = undefined
    generation.invalidate()
    invalidateGestures()
    cancelAutoSave()
    ++serial
    clearTimeout(timer)
    window.removeEventListener('online', wake)
    window.removeEventListener('focus', wake)
    document.removeEventListener('visibilitychange', visible)
    presence?.dispose()
    recovery.dispose()
    unsubscribe()
    channel.close()
    reads.clear()
    history.clear()
    historyConfirmations.clear()
    viewState = { ...inactiveView, status: 'error' }
    listeners.forEach(listener => listener())
    listeners.clear()
    const identity = state().session
    if (identity) void api.close(identity, crypto.randomUUID()).catch(() => { /* Server session expiry is the fallback. */ })
  }
  function disconnect(error?: unknown) {
    if (stopped || leaveUncertain) return
    if (revoked(error)) { stop(); owner.revoke(error instanceof CollaborationError && error.code === 'FORBIDDEN'); return }
    online = false
    reserved.clear()
    generation.invalidate()
    invalidateGestures()
    cancelAutoSave()
    lastDisconnect = ++serial
    presence?.dispose()
    channel.close()
    recovery.dispose()
    activity.clear()
    message = error instanceof Error ? error.message : '协同连接中断，正在重连'
    model.disconnected()
    if (expired(error)) model.readonly(error.code === 'SESSION_REPLACED' ? 'replaced' : 'expired')
    if (!connecting) scheduleReconnect()
  }
  function scheduleReconnect() {
    if (handingOff || leaveUncertain) return
    clearTimeout(timer)
    timer = setTimeout(reconnect, Math.min(1000 * 2 ** retryCount++, 15000))
  }
  function reconnect() {
    if (stopped || handingOff || leaveUncertain || connecting || online) return
    void connect().catch(() => { /* The failed attempt schedules its own retry. */ })
  }
  function visible() {
    if (document.visibilityState === 'visible') wake()
  }
  function wake() {
    if (stopped || handingOff || leaveUncertain || connecting) return
    if (!online) { reconnect(); return }
    const generation = serial
    if (probing === generation) return
    probing = generation
    void channel.rpc('heartbeat', {}).catch((error) => {
      if (generation === serial) disconnect(error)
    }).finally(() => {
      if (probing === generation) probing = undefined
    })
  }
  async function receive(event: WireEvent, generation: number) {
    if (event.canvasId !== canvasId || generation !== serial) return
    const before = state().session
    if (event.type === 'heartbeat.ack') {
      if (event.code && event.code !== 'OK') {
        throw new CollaborationError(event.code, event.error?.message || '协同心跳失败', event.error?.details, event.error?.retryable)
      }
      if (!event.payload || !Array.isArray(event.payload.locks)) throw new CollaborationError('INVALID_PROTOCOL', '协同心跳缺少节点锁')
      if (before && event.payload.sessionValid === false) throw new CollaborationError('SESSION_EXPIRED', '编辑会话已过期')
    }
    const applying = recovery.event(event)
    presence?.receive(event)
    if (event.type === 'presence.changed' && projected.isOwner) owner.refreshMembership()
    // The Host clock keeps running when Chromium throttles background timers.
    // Apply the authoritative locks before renewing, without waiting for a slow snapshot.
    if (event.type === 'heartbeat.ack' && online) {
      await Promise.all([applying, renewLocks(generation), inspect()])
      if (generation === serial) pollGeneration()
    } else await applying
    if (!stopped && generation === serial && before && !state().session) disconnect()
  }
  async function renew(lease: NodeLease, editActivity: boolean) {
    const result = await channel.rpc('lock.renew', { ...leaseCredential(lease), editActivity })
    return { ...lease, expiresAt: String(result.expiresAt) }
  }
  function inspect() {
    if (!inspecting) inspecting = settlePending().finally(() => { inspecting = undefined })
    return inspecting
  }
  async function settlePending() {
    const pending = journal.current()
    if (!pending || saving) return
    let result = await commands.inspect(pending.commandId, assertLive)
    // A missing receipt cannot rule out a late POST. Let the server settle the race.
    if (result.status === 'NOT_FOUND') result = await commands.cancel(pending, assertLive)
    if (result.status === 'COMMITTED' && result.result) confirmHistory(result.result)
    if (!journal.current()) historyConfirmations.delete(pending.commandId)
    message = result.status === 'CANCELLED' ? '上次保存未生效，草稿已保留' :
      result.status === 'NOT_FOUND' ? '保存结果尚未确认，请稍后刷新核对' : '已核对上次保存，请检查当前内容'
    publish()
  }
  async function renewLocks(generation: number) {
    if (renewing === generation) return
    renewing = generation
    try {
      for (const lease of Object.values(state().ownedLeases)) {
        if (generation !== serial || state().ownedLeases[lease.nodeId] !== lease) continue
        const editActivity = activity.delete(lease.nodeId)
        try {
          const renewed = await renew(lease, editActivity)
          if (generation === serial) model.renewed(renewed)
        } catch (error) {
          if (generation !== serial) return
          model.forgetLease(lease.nodeId, lease.lockEpoch)
          if (!(error instanceof CollaborationError && ['LOCK_EXPIRED', 'LOCK_NOT_OWNED'].includes(error.code))) throw error
        }
      }
    } finally { if (renewing === generation) renewing = undefined }
  }

  /** A read-only connection cannot replace another device's editing session. */
  function connect(edit = false, takeover = false): Promise<void> {
    if (stopped || handingOff) return Promise.reject(new CollaborationError('READ_ONLY', '画布上下文已关闭'))
    if (leaveUncertain) return Promise.reject(new CollaborationError('MEMBERSHIP_RESULT_UNKNOWN', '请先核对退出协作的结果'))
    if (connecting) return connecting
    clearTimeout(timer)
    recovery.dispose()
    recovery = createRecovery()
    const generation = ++serial
    online = false
    message = undefined
    const task = async () => {
      channel.close()
      presence?.dispose()
      presence = new CanvasPresence(api, publish)
      selection.connectionChanged()
      const editing = state().session
      let session
      if (editing) {
        try { session = await sessions.resume() }
        catch (error) { if (!expired(error)) throw error }
      } else if (edit) {
        session = takeover ? await sessions.takeOver() : await sessions.open()
        if (!session) message = '同一账号已在其他端编辑，可从「协作」选择「在此页面继续编辑」'
      }
      if (stopped || generation !== serial) {
        if (stopped && session)
          void api
            .close(
              { sessionId: session.sessionId, sessionEpoch: session.sessionEpoch, connectionId: session.connectionId },
              crypto.randomUUID(),
            )
            .catch(() => {
              /* Session expiry releases an unreachable grant. */
            })
        return
      }
      const grant = session ?? await api.subscribe(sessions.clientId, crypto.randomUUID())
      if (grant.actorUserId !== actorUserId) throw new CollaborationError('ACTOR_CHANGED', '登录用户已变化')
      if (stopped || generation !== serial) return
      await channel.connect(grant.ticket, state().session)
      if (stopped || generation !== serial) return
      if (session) storage.setItem(key + ':session', JSON.stringify({
        clientId: sessions.clientId, sessionId: session.sessionId, sessionEpoch: session.sessionEpoch, requestId: crypto.randomUUID(),
      }))
      if (editing || edit || state().sync !== 'ready') await recovery.recover()
      else await recovery.refreshLocks()
      if (stopped || generation !== serial) return
      await inspect()
      if (stopped || generation !== serial) return
      online = true
      retryCount = 0
      pollGeneration()
    }
    connecting = task().catch((error) => {
      if (generation === serial) disconnect(error)
      throw error
    }).finally(() => {
      connecting = undefined
      // The socket can close while the initial snapshot or receipts are still loading.
      if (!stopped && !online) scheduleReconnect()
      publish()
    })
    publish()
    return connecting
  }

  function recordRead(sessionId: string, version: string, ids: string[]) {
    if (!sessionId || !ready() || version !== projected.collaborationVersion) return
    const prior = reads.get(sessionId)
    const targets = prior?.version === version ? prior.targets : new Map<string, string>()
    for (const id of ids) {
      const dependencies = nodeDependencies(projected, id)
      if (dependencies) targets.set(id, dependencies)
    }
    reads.delete(sessionId)
    if (reads.size >= 64) reads.delete(reads.keys().next().value!)
    reads.set(sessionId, { version, targets })
  }

  async function exclusive<T>(action: () => Promise<T>, textNode?: string, writer?: ParameterQueue) {
    assertLive()
    if (busy || (parameters && parameters !== writer)) throw new CanvasAgentError('EDITOR_BUSY', '另一项编辑尚未完成')
    const generation = serial
    busy = true
    writing = textNode
    publish()
    try { return await action() }
    catch (error) {
      if (stopped || generation < lastDisconnect) throw error
      if (expired(error) || revoked(error)) disconnect(error)
      if (error instanceof CollaborationError && ['NODE_VERSION_CONFLICT', 'EDGE_VERSION_CONFLICT', 'GROUP_CLOSURE_CHANGED', 'VERSION_CONFLICT', 'LOCK_EXPIRED', 'LOCK_NOT_OWNED'].includes(error.code))
        await recovery.recover().catch(disconnectCurrent())
      throw error
    } finally {
      busy = false
      writing = undefined
      publish()
      if (releaseRequested) releaseView()
    }
  }

  function disconnectCurrent() {
    const generation = serial
    return (error: unknown) => { if (generation === serial) disconnect(error) }
  }

  /** Detaching a view during lock acquisition or save must not renew an invisible selection. */
  function releaseView() {
    if (parameters) {
      if (!detaching) {
        detaching = true
        const release = () => { detaching = false; releaseView() }
        // Already accepted edits belong to the resident writer, not the detached frame.
        void parameters.flush().then(release, release)
      }
      return
    }
    invalidateGestures()
    cancelAutoSave()
    releaseRequested = busy
    if (busy || stopped || !state().selectedNodeId) return
    void exclusive(() => selection.clear()).catch(disconnectCurrent())
  }

  async function ensureEditor(creating = false) {
    assertLive()
    if (!ready()) throw new CollaborationError('READ_ONLY', '请等待协同连接恢复')
    if (!canEdit()) throw new CollaborationError('READ_ONLY', '尚未确认权限或上次保存结果')
    if (!state().session) await connect(true)
    assertLive()
    const identity = state().session
    if (!identity && creating && state().edit === 'takeover-required')
      throw new CollaborationError('TAKEOVER_REQUIRED', message ?? '同一账号已在其他端编辑')
    if (!identity || !canEdit()) throw new CollaborationError('READ_ONLY', message ?? '未取得编辑会话')
    return identity
  }
  function draftBusy() {
    if (Object.keys(state().drafts).length) throw new CanvasAgentError('EDITOR_BUSY', '用户仍有未提交的文本，请先完成编辑')
  }
  function confirmHistory(receipt: CommitReceipt) {
    const confirm = historyConfirmations.get(receipt.commandId)
    historyConfirmations.delete(receipt.commandId)
    confirm?.(receipt)
  }
  /** Serialize UI commands with text and Agent writes, including unknown-result recovery. */
  async function commit(
    input: Pick<CommandPayload, 'operations' | 'baseVersion' | 'lockMode'> & Partial<CommandPayload>,
    identity: SessionIdentity, tokens: NodeLease[], verify: () => void,
    agent?: { requestId?: string; sessionId: string },
    confirmation?: (receipt: CommitReceipt) => void,
  ) {
    const snapshot = projected
    // Atomically acquired edit locks may reuse our own leases. They must never consume a pending run's reservation.
    const affected = new Set(Object.keys(input.expectedNodeRevisions ?? {}))
    for (const op of input.operations) {
      if (op.type === 'patchNode' || op.type === 'deleteNode') affected.add(op.nodeId)
      if (op.type === 'reorderEdges') affected.add(op.targetNodeId)
      if (op.type === 'createNode' && op.copyFrom) affected.add(op.copyFrom.nodeId)
    }
    if ([...affected].some(id => reserved.has(id))) throw new CanvasAgentError('NODE_BUSY', '正在等待生成任务接管节点')
    saving = true
    publish()
    try {
      const intent = await commands.prepare(input, {
        clientId: sessions.clientId, sessionEpoch: identity.sessionEpoch,
        ...(agent ? { requestId: agent.requestId, sessionId: agent.sessionId } : {}),
      })
      if (!agent) historyConfirmations.set(intent.commandId, confirmation ?? (receipt => history.record(snapshot, receipt)))
      try {
        const receipt = await commands.send(intent, { ...identity, lockTokens: tokens.map(leaseCredential) }, () => {
          verify()
          if (!ready() || !permitted() || state().session !== identity ||
            tokens.some(lease => state().ownedLeases[lease.nodeId]?.lockEpoch !== lease.lockEpoch)) throw conflict()
        })
        confirmHistory(receipt)
        return receipt
      } catch (error) {
        if (journal.current()?.commandId === intent.commandId) {
          message = '保存结果尚未确认，请刷新核对，不要重复提交'
          if (revoked(error) && state().session === identity) disconnect(error)
          const affectedNodeIds = input.operations.flatMap(op => 'nodeId' in op ? [op.nodeId] : [])
          const affectedEdgeIds = input.operations.flatMap(op => 'edgeId' in op ? [op.edgeId] : [])
          throw Object.assign(new CanvasAgentError('SUBMISSION_UNKNOWN', message), {
            requestPhase: 'sent_unknown', graphCommandId: intent.commandId, affectedNodeIds: [...new Set(affectedNodeIds)],
            ...(affectedEdgeIds.length ? { affectedEdgeIds } : {}),
          })
        }
        historyConfirmations.delete(intent.commandId)
        throw error
      }
    } finally { saving = false; publish() }
  }

  /** History uses current revisions and the same writer queue as user and Agent edits. */
  function historyFor(assertView: () => void): CollaborationHistory {
    return {
      available(direction: HistoryDirection) {
        try { assertView() }
        catch (error) {
          if (error instanceof CanvasAgentError || error instanceof CollaborationError) return false
          throw error
        }
        return !busy && canEdit() && !Object.values(state().drafts).some(draft => draft.conflict) && history.available(direction)
      },
      async apply(direction: HistoryDirection) {
        assertView()
        const generation = viewGeneration
        const verifyView = () => {
          assertView()
          assertLive()
          if (generation !== viewGeneration || releaseRequested) throw conflict()
        }
        if (textSave) await textSave
        verifyView()
        await exclusive(async () => {
          const identity = await ensureEditor()
          verifyView()
          await history.applyEntry({
            snapshot: () => projected,
            async flush() {
              if (edited) await drainDraft(edited)
              draftBusy()
              verifyView()
            },
            async commit(input, confirm) {
              const snapshot = projected
              const verify = () => {
                verifyView()
                if (!ready() || !permitted() || state().session !== identity || projected !== snapshot) throw conflict()
              }
              if (!canEdit()) throw conflict()
              verify()
              const affected = new Set(Object.keys(input.expectedNodeRevisions))
              for (const op of input.operations) if (op.type === 'patchNode' || op.type === 'deleteNode') affected.add(op.nodeId)
              const tokens = Object.values(state().ownedLeases).filter(lease => affected.has(lease.nodeId))
              const receipt = await commit(
                { ...input, baseVersion: snapshot.collaborationVersion },
                identity,
                tokens,
                verify,
                undefined,
                confirm,
              )
              for (const token of tokens) {
                if (receipt.releasedNodeIds.includes(token.nodeId)) model.forgetLease(token.nodeId, token.lockEpoch)
              }
              return receipt
            },
          }, direction)
          message = undefined
        })
      },
    }
  }

  /** A view may be replaced while an editor session or a node lock is being acquired. */
  function graphFor(assertView: () => void): CollaborationGraph {
    async function execute(
      action: GraphAction | undefined, expectedVersion: string, ids: string[],
      check: () => void, drop?: () => Promise<GraphAction>, writer?: ParameterQueue, confirmed?: (version: string) => void,
    ) {
      const generation = viewGeneration
      const verify = () => {
        assertLive()
        if (!writer) assertView()
        check()
        if (generation !== viewGeneration || releaseRequested) throw conflict()
      }
      verify()
      if (expectedVersion !== projected.collaborationVersion) throw conflict()
      if (ids.some(id => reserved.has(id))) throw new CanvasAgentError('NODE_BUSY', '正在等待生成任务接管节点')
      const priorDraft = edited
      const original = projected
      if (textSave) await textSave
      return exclusive(async () => {
        verify()
        if (edited) await drainDraft(edited)
        draftBusy()
        const identity = await ensureEditor(action?.type === 'create' || action?.type === 'createTool')
        verify()
        // Only advance the revision of a text draft confirmed by this runtime.
        if (projected.collaborationVersion !== expectedVersion &&
          (!priorDraft || lastTextCommit?.id !== priorDraft || lastTextCommit.version !== projected.collaborationVersion ||
            projected.nodeRevisions[priorDraft] === original.nodeRevisions[priorDraft] ||
            BigInt(projected.collaborationVersion) !== BigInt(expectedVersion) + 1n)) throw conflict()
        const snapshot = projected
        const target = ids.length === 1 ? ids[0] : undefined
        const previous = state().selectedNodeId
        let held: NodeLease | undefined
        try {
          if (drop) {
            if (!ids.length || ids.some(id => !findCanvasNode(snapshot.graph, id) || !snapshot.nodeRevisions[id])) throw conflict()
            if (target) {
              await selection.select(target)
              held = state().ownedLeases[target]
              if (!held) throw conflict()
            }
            verify()
            if (
              state().session !== identity ||
                !canEdit() ||
                snapshot.collaborationVersion !== projected.collaborationVersion
            )
              throw conflict()
            if (target) recordActivity(target)
            action = await drop()
            const targets = action.type === 'move' ? action.positions.map(item => item.id) : action.type === 'resize' ? [action.id] : []
            if (!targets.length || new Set(targets).size !== targets.length || targets.some(id => !ids.includes(id))) throw conflict()
          }
          if (!action || action.type === 'agentCreate' || action.type === 'createFormal') throw conflict()
          if (action.type === 'createTool') {
            owner.requireTool(action.nodeType)
            if (action.sourceId) {
              held = state().ownedLeases[action.sourceId]
              if (!held || state().selectedNodeId !== action.sourceId) throw conflict()
              recordActivity(action.sourceId)
            }
          }
          if (action.type === 'configureTool' || action.type === 'createInputs' ||
              ((action.type === 'parameters' || action.type === 'reorderInputs') && findCanvasNode(projected.graph, action.id)?.type.endsWith('Tool')))
            owner.requireTool(editableTool(projected, action.id).type)
          if (action.type === 'configure' || action.type === 'configureTool' || action.type === 'createInputs' || action.type === 'parameters' || action.type === 'reorderInputs' || action.type === 'gridCrop' || action.type === 'selectResult') {
            if (state().selectedNodeId !== action.id || !state().ownedLeases[action.id]) throw conflict()
            held = state().ownedLeases[action.id]
            recordActivity(action.id)
          }
          const validate = () => {
            verify()
            if (identity !== state().session || projected.collaborationVersion !== snapshot.collaborationVersion ||
              (held && state().ownedLeases[held.nodeId]?.lockEpoch !== held.lockEpoch)) throw conflict()
          }
          validate()
          if (!canEdit()) throw conflict()
          const operations = protectEdgeEndpoints(snapshot, planGraphAction(snapshot, action,
            action.type === 'create' || action.type === 'createBatch' || action.type === 'createInputs' || action.type === 'configure' || action.type === 'parameters' || action.type === 'createTool' || action.type === 'gridCrop' ? owner.catalog() : undefined))
          if (!operations.length) { confirmed?.(snapshot.collaborationVersion); return [] }
          if (action.type === 'createBatch' || action.type === 'create' || action.type === 'createTool') {
            await Promise.all(operations.map(op => sizeMaterial(op)))
            validate()
          }
          if (action.type === 'selectResult') {
            const source = findCanvasNode(snapshot.graph, action.id)
            if (!source) throw conflict()
            await sizeResultSelection(operations[0], source)
            validate()
          }
          const expectedNodeRevisions = groupRevisions(snapshot, operations)
          if (action.type === 'reorderInputs' || action.type === 'gridCrop') expectedNodeRevisions[action.id] = snapshot.nodeRevisions[action.id]
          const affected = new Set(Object.keys(expectedNodeRevisions))
          for (const op of operations) {
            if (op.type === 'patchNode' || op.type === 'deleteNode') affected.add(op.nodeId)
          }
          const tokens = Object.values(state().ownedLeases).filter(lease => affected.has(lease.nodeId))
          const lockMode = held && affected.size === 1 && !findCanvasNode(snapshot.graph, held.nodeId)?.parentId ? 'PREHELD' : 'ATOMIC_EPHEMERAL'
          const receipt = await commit(
            { baseVersion: snapshot.collaborationVersion, operations, expectedNodeRevisions, lockMode },
            identity,
            tokens,
            validate,
          )
          confirmed?.(receipt.committedVersion)
          for (const token of tokens) {
            if (receipt.releasedNodeIds.includes(token.nodeId)) model.forgetLease(token.nodeId, token.lockEpoch)
          }
          message = undefined
          return operations.flatMap(op => op.type === 'createNode' ? [op.nodeId] : [])
        } finally {
          if (
            held &&
              previous !== held.nodeId &&
              state().session === identity &&
              state().ownedLeases[held.nodeId]?.lockEpoch === held.lockEpoch
          ) {
            await selection.clear().catch(disconnectCurrent())
          }
        }
      }, undefined, writer)
    }
    function startParameters(id: string) {
      const session = state().session
      const grant = state().ownedLeases[id]
      const stamp = viewGeneration
      let version = projected.collaborationVersion
      const check = () => {
        const lease = state().ownedLeases[id]
        if (parameters !== queue || stamp !== viewGeneration || releaseRequested || !ready() || !permitted() ||
          !session || state().session !== session || state().selectedNodeId !== id ||
          !grant || !lease || lease.token !== grant.token || lease.lockEpoch !== grant.lockEpoch || reserved.has(id)) throw conflict()
      }
      const queue: ParameterQueue = new ParameterQueue(id, check, async (edits) => {
        await execute({ type: 'parameters', id, edits }, version, [id], check, undefined, queue, (next) => { version = next })
      }, (error) => {
        if (parameters !== queue) return
        parameters = undefined
        parameterDraft = error ? queue.recoveryText() : undefined
        persistParameters(parameterDraft)
        parameterError = error ? reviewParameters + (error instanceof Error ? error.message : '') : undefined
        publish()
      })
      return queue
    }
    return {
      version() { assertView(); return projected.collaborationVersion },
      parameterGuard(id) {
        const stamp = viewGeneration
        const { session, ownedLeases } = state()
        const grant = ownedLeases[id]
        const inputKey = () => JSON.stringify(projected.graph.edges.filter(edge => edge.target === id)
          .map(edge => [edge.id, projected.edgeRevisions[edge.id], edge.source, projected.nodeRevisions[edge.source]]))
        const inputs = inputKey()
        return () => inputs === inputKey() && !!session && !!grant && stamp === viewGeneration && session === state().session &&
          state().selectedNodeId === id && grant.token === state().ownedLeases[id]?.token &&
          grant.lockEpoch === state().ownedLeases[id]?.lockEpoch && ready() && permitted() && !releaseRequested
      },
      changeParameter(id, edit) {
        assertView()
        if (detaching || (!parameters && !canDraft(id)) || state().drafts[id]?.conflict) throw conflict()
        editableSelection(id)
        const starting = !parameters
        parameters ??= startParameters(id)
        try { parameters.change(id, edit) }
        catch (error) {
          if (starting) parameters = undefined
          throw error
        }
        recordActivity(id)
        parameterError = undefined
        persistParameters(parameters.recoveryText())
        if (starting) publish()
      },
      discardParameters(draft) {
        assertView()
        if (draft !== parameterDraft) throw conflict()
        storage.removeItem(parameterKey)
        parameterError = undefined
        parameterDraft = undefined
        publish()
      },
      async flushParameters(id) {
        assertView()
        if (id && (parameters && parameters.id !== id || state().selectedNodeId !== id)) throw conflict()
        if (parameters) await parameters.flush()
        assertView()
        if (parameterError || (id && (state().selectedNodeId !== id || !state().ownedLeases[id]))) throw conflict()
      },
      edit(id) {
        assertView()
        const version = projected.collaborationVersion
        const stamp = viewGeneration
        const session = state().session
        const grant = state().ownedLeases[id]
        const current = () => ready() && permitted() && stamp === viewGeneration && !releaseRequested &&
          session && state().session === session && grant && state().selectedNodeId === id &&
          state().ownedLeases[id]?.token === grant.token && state().ownedLeases[id]?.lockEpoch === grant.lockEpoch &&
          projected.collaborationVersion === version
        const check = () => { if (!current()) throw conflict() }
        check()
        return {
          version,
          isCurrent: () => !!current() && canEdit() && !reserved.has(id) && !parameters && !detaching,
          recordActivity() { if (current()) recordActivity(id) },
          async save(action) {
            if ((action.type !== 'configure' && action.type !== 'configureTool' && action.type !== 'createInputs' && action.type !== 'reorderInputs' && action.type !== 'selectResult' && action.type !== 'gridCrop') || action.id !== id) throw conflict()
            return execute(structuredClone(action), version, [id], check)
          },
        }
      },
      apply: async (action, version = projected.collaborationVersion) =>
        execute(structuredClone(action), version, action.type === 'createTool' && action.sourceId ? [action.sourceId] : [], assertView),
      begin(ids) {
        const version = projected.collaborationVersion
        const targets = [...new Set(ids)]
        const gesture = graphGesture(async (drop, check) => {
          try { return await execute(undefined, version, targets, check, drop) }
          finally { gestures.delete(gesture) }
        })
        gestures.add(gesture)
        return gesture
      },
    }
  }

  /** Only a confirmed read by this conversation authorizes graph edits. No view or selection is required. */
  async function agentCommand(
    version: string,
    sessionId: string,
    check: () => void,
    action?: GraphAction | GraphAction[],
    requestId?: string,
    processOps?: EditOperation[],
  ) {
    const proof = reads.get(sessionId)
    const targets = new Set<string>()
    let borrowed: NodeLease[] = []
    function verify() {
      assertLive()
      check()
      draftBusy()
      if (!proof || reads.get(sessionId) !== proof || proof.version !== version || projected.collaborationVersion !== version ||
          !ready() || !permitted() || parameterDraft !== undefined) throw conflict()
      if (processOps && !projected.permissions.canExecute) throw new CollaborationError('READ_ONLY', '当前账号不可执行工具')
      for (const id of targets) {
        if (!proof.targets.has(id) || proof.targets.get(id) !== nodeDependencies(projected, id)) throw conflict()
        const current = state()
        const lease = current.ownedLeases[id]
        if (reserved.has(id) || (lease && (current.selectedNodeId !== id || lease.holderSessionId !== current.session?.sessionId)))
          throw new CanvasAgentError('NODE_BUSY', '节点正在编辑，请稍后重新读取')
      }
      for (const lease of borrowed) {
        const current = state()
        const active = current.ownedLeases[lease.nodeId]
        if (current.selectedNodeId !== lease.nodeId || current.session?.sessionId !== lease.holderSessionId ||
            active?.token !== lease.token || active.lockEpoch !== lease.lockEpoch) throw conflict()
      }
    }
    verify()
    const identity = await ensureEditor()
    verify()
    const snapshot = projected
    const actions = action ? [action].flat() : []
    const planned = processOps ?? actions.flatMap((item) => {
      if (item.type === 'createFormal') throw conflict()
      if (item.type === 'createTool') owner.requireTool(item.nodeType)
      if (item.type === 'configureTool') owner.requireTool(editableTool(snapshot, item.id).type)
      if ('id' in item) targets.add(item.id)
      if (item.type === 'agentCreate') {
        const { placement } = item.input.kind === 'node' ? item.input.node : item.input.asset
        if (placement?.mode === 'after') targets.add(placement.anchorNodeId)
      }
      return planGraphAction(snapshot, item, owner.catalog())
    })
    const operations = protectEdgeEndpoints(snapshot, planned)
    const expectedNodeRevisions = groupRevisions(snapshot, operations)
    for (const op of operations) {
      if (op.type === 'patchNode' || op.type === 'deleteNode') targets.add(op.nodeId)
      if (op.type === 'createNode' && op.copyFrom) targets.add(op.copyFrom.nodeId)
      if (op.type === 'reorderEdges') {
        targets.add(op.targetNodeId)
        expectedNodeRevisions[op.targetNodeId] = snapshot.nodeRevisions[op.targetNodeId]
      }
    }
    for (const id of Object.keys(expectedNodeRevisions)) targets.add(id)
    verify()
    if (!operations.length) return { version, operations, unchanged: true }
    for (const op of operations) if (op.type === 'createNode') await sizeMaterial(op)
    verify()
    const affected = new Set(Object.keys(expectedNodeRevisions))
    for (const op of operations) {
      if (op.type === 'patchNode' || op.type === 'deleteNode') affected.add(op.nodeId)
      if (op.type === 'reorderEdges') affected.add(op.targetNodeId)
    }
    borrowed = Object.values(state().ownedLeases).filter(lease => affected.has(lease.nodeId))
    verify()
    const result = await commit({ baseVersion: version, operations, expectedNodeRevisions, lockMode: 'ATOMIC_EPHEMERAL' },
      identity, borrowed, verify, { sessionId, requestId })
    for (const lease of borrowed) {
      if (result.releasedNodeIds.includes(lease.nodeId)) model.forgetLease(lease.nodeId, lease.lockEpoch)
    }
    if (proof && reads.get(sessionId) === proof && projected.collaborationVersion === result.committedVersion) {
      const unchanged = [...proof.targets].filter(([id, prior]) => prior === nodeDependencies(projected, id))
      reads.set(sessionId, { version: result.committedVersion, targets: new Map(unchanged) })
      const created = operations.flatMap(op => op.type === 'createNode' ? [op.nodeId] : [])
      recordRead(sessionId, result.committedVersion, [...targets, ...created])
    }
    return { version: result.committedVersion, operations, unchanged: result.eventId === null }
  }

  async function save(id: string, changes: NodeChanges, agent?: {
    version: string
    sessionId: string
    requestId?: string
    check(): void
  }): Promise<SaveReceipt> {
    const observed = projected
    const draft = state().drafts[id]
    const proof = agent && reads.get(agent.sessionId)
    const revision = draft?.baseRevision ?? observed.nodeRevisions[id]
    function verify() {
      assertLive()
      editableText(projected, id)
      if (agent) {
        agent.check()
        draftBusy()
        if (!proof || proof.version !== agent.version || reads.get(agent.sessionId) !== proof ||
          !proof.targets.has(id) || proof.targets.get(id) !== nodeDependencies(projected, id) ||
          (changes.title !== undefined && projected.collaborationVersion !== proof.version)) throw conflict()
      } else if (!state().ownedLeases[id] || draft?.conflict || state().drafts[id]?.conflict) throw conflict()
      if (revision !== projected.nodeRevisions[id]) throw conflict()
    }
    verify()
    const identity = await ensureEditor()
    verify()
    const lease = state().ownedLeases[id]
    const operations = planNativeGraph(projected, id, changes, revision)
    let confirmedRevision = revision
    const baseVersion = agent?.version ?? projected.collaborationVersion
    const receipt: SaveReceipt = { status: 'saved', canvasId, version: projected.collaborationVersion, affectedNodeIds: [id], unchanged: !operations.length }
    if (operations.length) {
      const result = await commit({
        operations, baseVersion, lockMode: agent || editableText(projected, id).parentId ? 'ATOMIC_EPHEMERAL' : 'PREHELD',
      }, identity, lease ? [lease] : [], verify, agent)
      confirmedRevision = result.nodeRevisions[id] ?? revision
      receipt.version = result.committedVersion
      receipt.unchanged = result.eventId === null
    }
    if (agent) {
      if (proof && reads.get(agent.sessionId) === proof && projected.collaborationVersion === receipt.version) {
        // The receipt covers only this node. Never grant a fresh revision for a peer's unread edit.
        const unchanged = [...proof.targets].filter(([target, prior]) => prior === nodeDependencies(projected, target))
        reads.set(agent.sessionId, { version: receipt.version, targets: new Map(unchanged) })
        recordRead(agent.sessionId, receipt.version, [id])
      }
    } else if (draft) {
      assertLive()
      if (
        projected.nodeRevisions[id] !== confirmedRevision ||
        projected.graph.nodes.find(node => node.id === id)?.data.value !== changes.text
      )
        throw conflict()
      lastTextCommit = { id, version: receipt.version }
      model.acknowledgeDraft(id, draft.patch, draft.removePaths)
      persistDraft(id)
    }
    return receipt
  }

  function persistDraft(id: string) {
    const draft = state().drafts[id]
    try {
      if (!draft) storage.removeItem(key + ':draft')
      else storage.setItem(key + ':draft', JSON.stringify({ id, value: viewState.draft, revision: draft.baseRevision }))
    } catch {
      message = draft ? '草稿仅保存在当前窗口，请在退出前另行保留' : '本机草稿清理失败，请重新打开后核对'
      publish()
    }
  }

  // Baseline editNode/save: trailing 500 ms, one writer, newer input survives each receipt.
  async function drainDraft(id: string) {
    clearTimeout(autoSave)
    for (let attempt = 0; attempt < 8; attempt++) {
      if (!state().drafts[id] || releaseRequested) return
      const text = viewState.draft ?? ''
      if (text.length > MAX_CONTENT_LENGTH) throw new CollaborationError('INVALID_ARGUMENT', '文本过长，请缩短后再保存')
      await save(id, { text })
      if (!state().drafts[id]) {
        cancelAutoSave()
        return
      }
    }
    throw new CollaborationError('EDIT_IN_PROGRESS', '节点仍有新修改，请稍后切换')
  }

  function saveText(id: string) {
    if (textSave) return textSave
    if (parameters) return parameters.flush()
    textSave = exclusive(() => drainDraft(id), id).finally(() => { textSave = undefined })
    return textSave
  }

  function change(id: string, value: string) {
    assertLive()
    if (!canDraft(id)) throw conflict()
    editableText(projected, id)
    recordActivity(id)
    message = undefined
    model.draft(id, { data: { value } })
    persistDraft(id)
    edited = id
    clearTimeout(autoSave)
    scheduleAutoSave(id)
  }

  function scheduleAutoSave(id: string) {
    autoSave = setTimeout(() => {
      if (edited !== id || stopped || writing === id) return
      // A pending lock acquisition can fail, leaving the old node selected.
      if (busy) { scheduleAutoSave(id); return }
      void saveText(id).catch((error) => {
        cancelAutoSave()
        message = error instanceof Error ? error.message : '自动保存失败，请在协作菜单中核对草稿'
        publish()
      })
    }, 500)
  }

  function editableSelection(id: string) {
    if (reserved.has(id)) throw new CanvasAgentError('NODE_BUSY', '正在等待生成任务接管节点')
    const node = projected.graph.nodes.find(item => item.id === id)
    if (node?.type.endsWith('Tool')) {
      owner.requireTool(node.type)
      return editableTool(projected, id)
    }
    return node?.type === 'text' ? editableText(projected, id) : editableMedia(projected, id)
  }

  async function prepareImport(version: string) {
    const generation = viewGeneration
    const identity = await exclusive(async () => {
      draftBusy()
      if (projected.collaborationVersion !== version) throw conflict()
      return ensureEditor()
    })
    const active = () => generation === viewGeneration && !releaseRequested && canEdit() &&
      !Object.keys(state().drafts).length && state().session === identity && projected.collaborationVersion === version
    if (!active()) throw conflict()
    return active
  }

  /** The file transfer is outside the write queue. Only the original live selection may publish its registered URL. */
  async function material(id: string, resolveUrl: (active: () => boolean) => Promise<string>) {
    editableMedia(projected, id)
    const generation = viewGeneration
    const identity = state().session
    const lease = state().ownedLeases[id]
    const revision = projected.nodeRevisions[id]
    if (!identity || !lease || !revision || !canDraft(id)) throw conflict()
    const active = () => generation === viewGeneration && !releaseRequested && ready() && permitted() &&
      state().session === identity && state().selectedNodeId === id && state().ownedLeases[id]?.token === lease.token &&
      state().ownedLeases[id]?.lockEpoch === lease.lockEpoch && projected.nodeRevisions[id] === revision
    const verify = () => { if (!active()) throw conflict() }
    recordActivity(id)
    const url = await resolveUrl(active)
    verify()
    const operations = planMaterialChange(projected, id, url)
    if (!operations.length) return
    await sizeMaterial(operations[0], editableMedia(projected, id))
    verify()
    await exclusive(async () => {
      verify()
      draftBusy()
      if (!canEdit()) throw conflict()
      await commit({
        baseVersion: projected.collaborationVersion, lockMode: 'PREHELD', expectedNodeRevisions: { [id]: revision }, operations,
      }, identity, [lease], verify)
      message = undefined
    })
  }

  function pendingPersonalWork() {
    return busy || saving || edited || textSave || parameters || parameterDraft !== undefined ||
      reserved.size || gestures.size || selection.transitioning || Object.keys(state().ownedLeases).length ||
      Object.keys(state().drafts).length || journal.current() || storage.getItem(key + ':draft') !== null ||
      storage.getItem(parameterKey) !== null || generation.hasPending() || agentProcesses.hasPending() ||
      pendingTools.size || tools?.records().some(toolPending)
  }

  // Baseline returnToPersonal also covers a desktop subscription that never opened an editor.
  async function returnToPersonal(protocol: 'LEGACY' | 'COLLAB') {
    const { session, snapshot } = state()
    if (!snapshot?.isOwner || snapshot.collaborationActive !== false || stopped || !owner.active() ||
        handingOff || connecting || leaveUncertain || pendingPersonalWork()) return
    if (protocol === 'COLLAB' && (!session || !canEdit())) return

    handingOff = true
    try {
      // Closing the channel stops the Host heartbeat. A lost receipt is resolved by a new read.
      disconnect()
      if (protocol === 'COLLAB' && session) {
        const result = await api.returnToPersonal(session, snapshot.collaborationVersion, crypto.randomUUID())
        if (stopped || !owner.active() || !result.closed || result.collaborationActive || result.writeProtocol !== 'LEGACY') return
        model.readonly()
      }
      const latest = await api.read(snapshot.collaborationVersion)
      if (stopped || !owner.active()) return
      requireSnapshot(latest, api, canvasId)
      if (latest.actorUserId !== actorUserId || !latest.isOwner || !latest.permissions.canEdit ||
          BigInt(latest.collaborationVersion) < BigInt(snapshot.collaborationVersion) || pendingPersonalWork()) return
      model.updateMembership(latest.collaborationActive === true)
      if (latest.writeProtocol !== 'LEGACY' || latest.collaborationActive !== false || !isTrustedCanvasVersion(latest.versionNumber)) return
      storage.removeItem(key + ':session')
      model.readonly()
      stop()
      return latest
    } finally {
      handingOff = false
      if (!stopped && owner.active()) reconnect()
    }
  }

  async function refresh() {
    if (stopped) throw new CollaborationError('READ_ONLY', '画布上下文已关闭')
    if (!online) return connect()
    const generation = serial
    try {
      await recovery.recover()
      if (generation === serial) await inspect()
    } catch (error) {
      if (generation === serial) disconnect(error)
      throw error
    }
  }
  function groupsFor(assertView: () => void) {
    if (!api.groupRuns) return
    return { canvasId, ...groupRunsFor(api.groupRuns, (id, interrupt) => {
      assertView()
      assertLive()
      const group = projected.graph.nodes.find(node => node.id === id && node.type === 'group')
      if (!ready() || !group || !projected.permissions.canRead || (interrupt && group.data.interruptible === false)) throw conflict()
      return serial
    }) }
  }
  /** Bind project writes and exports to the exact view, session, lease and confirmed inputs. */
  async function openTool(id: string, type: string, assertView: () => void): Promise<ToolLease> {
    assertView()
    const stamp = viewGeneration
    const initialNode = editableTool(projected, id)
    if (initialNode.type !== type || !projected.graph.nodes.some(node => node.id === id)) throw conflict()
    const initialRevision = projected.nodeRevisions[id]
    await view.select(id)
    const session = state().session
    const lease = state().ownedLeases[id]
    if (!session || !lease || !initialRevision || initialRevision !== projected.nodeRevisions[id]) throw conflict()
    const inputKey = () => JSON.stringify(projected.graph.edges.filter(edge => edge.target === id &&
      projected.graph.nodes.some(node => node.id === edge.source))
      .map(edge => [edge.id, projected.edgeRevisions[edge.id], edge.source, projected.nodeRevisions[edge.source]]))
    let inputs = inputKey()
    let revision = initialRevision
    let writingTool = false
    const assertActive = () => {
      assertView()
      assertLive()
      const current = state()
      if (stamp !== viewGeneration || releaseRequested || !online || !channel.isReady() || !permitted() ||
          current.session !== session || current.selectedNodeId !== id || current.ownedLeases[id]?.token !== lease.token ||
          current.ownedLeases[id]?.lockEpoch !== lease.lockEpoch || (!writingTool && type !== 'videoEditorTool' && inputs !== inputKey()) ||
          (!writingTool && projected.nodeRevisions[id] !== revision)) throw conflict()
      owner.requireTool(type)
    }
    const verify = () => {
      assertActive()
      if (
        !canEdit() ||
        reserved.has(id) ||
        revision !== projected.nodeRevisions[id] ||
        editableTool(projected, id).type !== type
      )
        throw conflict()
    }
    const assertExport = () => {
      verify()
      if (inputs !== inputKey()) throw new CollaborationError('VERSION_CONFLICT', '输入节点已变化，请保存工程后重新打开编辑器')
    }
    verify()
    recordActivity(id)
    const project = async (input?: { document: unknown; mediaRefs: unknown[] }) => {
      verify()
      if (!api.editorProject || type !== 'videoEditorTool') throw conflict()
      const result = await api.editorProject(id, input && { ...input, collaboration: {
        sessionId: session.sessionId, connectionId: session.connectionId, sessionEpoch: session.sessionEpoch,
        lockEpoch: lease.lockEpoch, token: lease.token,
      } })
      verify()
      return result
    }
    return {
      environment: api.identity().environment,
      recordActivity() {
        if (stamp === viewGeneration && !releaseRequested && online && state().session === session &&
            state().selectedNodeId === id && state().ownedLeases[id]?.token === lease.token &&
            state().ownedLeases[id]?.lockEpoch === lease.lockEpoch) recordActivity(id)
      },
      id,
      session,
      assertActive,
      assertExport,
      subscribe: view.subscribe,
      snapshot: () => projected,
      catalog: owner.catalog,
      reportError: reportToolError,
      project: { read: () => project(), write: (document, mediaRefs) => exclusive(() => project({ document, mediaRefs })) },
      async commit(operations) {
        assertExport()
        if (!operations.length) return
        await exclusive(async () => {
          assertExport()
          draftBusy()
          const snapshot = projected
          const local = type === 'videoClipTool' || type === 'audioClipTool' || type === 'poseTool'
          const guarded = protectEdgeEndpoints(snapshot, local ? protectToolInputs(snapshot, id, operations) : operations)
          const revisions = { ...groupRevisions(snapshot, guarded), [id]: revision }
          for (const op of guarded) if (op.type === 'deleteNode' || op.type === 'patchNode') revisions[op.nodeId] = op.nodeRevision
          const tokens = Object.values(state().ownedLeases).filter(item => Object.hasOwn(revisions, item.nodeId))
          writingTool = true
          try {
            const result = await commit({ operations: guarded, baseVersion: snapshot.collaborationVersion, expectedNodeRevisions: revisions,
              lockMode: Object.keys(revisions).length === 1 ? 'PREHELD' : 'ATOMIC_EPHEMERAL' }, session, tokens, () => {
              assertActive()
              if (snapshot !== projected || revision !== projected.nodeRevisions[id]) throw conflict()
            })
            revision = result.nodeRevisions[id] ?? revision
            if (local) inputs = inputKey()
          } finally { writingTool = false }
          assertActive()
        })
      },
      async execute(ids, check, action) {
        return exclusive(async () => {
          verify()
          const validate = () => {
            assertActive()
            if (!projected.permissions.canExecute || !canEdit()) throw conflict()
            check()
          }
          validate()
          if (ids.some(nodeId => reserved.has(nodeId))) throw conflict()
          const held = await reserve([...new Set(ids)], session, validate)
          try { return await action(() => { validate(); held.verify() }) }
          finally { await held.release() }
        })
      },
    }
  }
  function editorsFor(assertView: () => void): SpecialistEditors {
    async function selectedTool(id: string) {
      assertView()
      const current = view.graph!.parameterGuard!(id)
      if (!current()) throw conflict()
      await view.graph!.flushParameters!(id)
      assertView()
      if (!current()) throw conflict()
      return openTool(id, editableTool(projected, id).type, assertView)
    }
    return {
      async prepareLayer(id, source, file) {
        return prepareLayer(await selectedTool(id), source, file)
      },
      async refreshTasks() {
        assertView()
        await Promise.all([nativeRuns.refresh(), storyboardRuns.refresh()])
        assertView()
        await refresh()
      },
      draftScope(id) {
        assertView()
        const inputKey = JSON.stringify(projected.graph.edges.filter(edge => edge.target === id)
          .map(edge => [edge.id, projected.edgeRevisions[edge.id], edge.source, projected.nodeRevisions[edge.source]]))
        return { canvasId, actorUserId, environment: api.identity().environment, inputKey }
      },
      async storyboard(id, selection) {
        const plan = structuredClone(selection)
        return storyboardRuns.open(await selectedTool(id), plan)
      },
      async nativeTool(id, request) {
        const frozen = request && (request.kind === 'inpaint' ? { ...request } : structuredClone(request))
        return nativeRuns.open(await selectedTool(id), frozen)
      },
      async videoExport(id) { return createVideoClipExport(await selectedTool(id), actorUserId, storage) },
      async storyboardExport(id) { return createLocalToolExport(await selectedTool(id), actorUserId, storage) },
      async imageExport(id) { return createLocalToolExport(await selectedTool(id), actorUserId) },
      async videoProcess(id) { return processing.open(await openTool(id, 'videoProcessTool', assertView)) },
      async videoEditor(id) {
        const { createVideoEditorSession } = await import('./localEditors')
        return createVideoEditorSession(await openTool(id, 'videoEditorTool', assertView))
      },
      async directorDesk(id) {
        const { createDirectorSession } = await import('./localEditors')
        return createDirectorSession(await openTool(id, 'directorDeskTool', assertView))
      },
    }
  }
  function requireSyncedOwner() {
    assertLive()
    if (!projected.isOwner || !canEdit() || leaveUncertain || state().edit === 'takeover-required' ||
        saving || edited || textSave || parameters || Object.keys(state().drafts).length || pendingTools.size)
      throw new CollaborationError('READ_ONLY', '仅画布所有者可在同步完成后操作')
  }
  const view: CollaborationView = {
    share: thumbnailUrl => exclusive(async () => {
      requireSyncedOwner()
      const original = projected
      await api.ensureIdentity()
      requireSyncedOwner()
      if (!api.share || original !== projected) throw conflict()
      const { nodes, edges, virtualNodes, virtualEdges } = original.graph
      const prepared = nodes.map((node) => {
        const data = { ...node.data }
        for (const field of ['taskInfo', 'storyboardInfo']) {
          const value = data[field]
          if (value && typeof value === 'object' && !Array.isArray(value)) data[field] = { ...value, status: 'success' }
        }
        return { ...node, data }
      })
      const code = await api.share(original.name, JSON.stringify({ nodes: prepared, edges, virtualNodes, virtualEdges }), thumbnailUrl)
      requireSyncedOwner()
      return code
    }),
    rename: (previous, name) => exclusive(async () => {
      requireSyncedOwner()
      if (!name.trim()) throw new CollaborationError('INVALID_ARGUMENT', '命名不能为空')
      await api.ensureIdentity()
      requireSyncedOwner()
      if (!api.rename || previous !== projected.name) throw conflict()
      if (name.trim() === previous) return
      await api.rename(name.trim())
      await refresh()
      if (projected.name !== name.trim()) throw conflict()
    }),
    backup: copies && {
      current() { assertLive(); return copies.current() },
      prepare(name) {
        assertLive()
        if (!viewState.backupAvailable) throw new CollaborationError('READ_ONLY', '请先确认备份权限并完成画布同步')
        return copies.prepare(projected.collaborationVersion, name)
      },
      async resolve(record, retry, submitIfAbsent) {
        assertLive()
        if (backupInFlight) throw new CollaborationError('EDITOR_BUSY', '备份正在确认，请稍后重试')
        backupInFlight = true
        try {
          await api.ensureIdentity()
          assertLive()
          if (submitIfAbsent && (!viewState.backupAvailable || record.intent.expectedCanvasVersion !== projected.collaborationVersion))
            throw new CollaborationError('READ_ONLY', '备份权限或画布版本已变化，请先查询原备份')
          return await copies.resolve(record, retry, submitIfAbsent)
        } finally { backupInFlight = false }
      },
      dismiss(record) { assertLive(); copies.dismiss(record) },
    },
    editors: editorsFor(assertLive),
    groupRuns: groupsFor(assertLive),
    graph: graphFor(assertLive),
    generation: generation.forView(assertLive),
    history: historyFor(assertLive),
    getState: () => viewState,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    async select(id) {
      assertLive()
      if (parameters) await parameters.flush()
      if (state().selectedNodeId === id && canDraft(id)) return
      if (textSave) await textSave
      await exclusive(async () => {
        if (!state().drafts[id] && !edited) draftBusy()
        editableSelection(id)
        await ensureEditor()
        editableSelection(id)
        await selection.select(id)
        parameterError = undefined
        message = undefined
      })
    },
    change, material, prepareImport,
    async save(id, value) {
      if (value.length > MAX_CONTENT_LENGTH) throw new CollaborationError('INVALID_ARGUMENT', '文本过长，请缩短后再保存')
      if (viewState.selectedId !== id || value !== viewState.draft) throw conflict()
      if (!state().ownedLeases[id] || state().drafts[id]?.conflict) throw conflict()
      await saveText(id)
    },
    discard(id) {
      if (busy) throw new CanvasAgentError('EDITOR_BUSY', '正在处理上一次编辑，请稍后重试')
      if (stopped || !state().drafts[id]) return
      storage.removeItem(key + ':draft')
      cancelAutoSave()
      message = undefined
      model.discardDraft(id)
    },
    async release(id) {
      if (parameters) await parameters.flush()
      if (textSave) await textSave
      await exclusive(async () => {
        if (state().selectedNodeId === id) await selection.clear()
      })
    },
    async takeOver() {
      if (!viewState.takeoverAvailable || connecting || !canEdit() || state().edit !== 'takeover-required') throw conflict()
      await exclusive(async () => {
        await connect(true, true)
        if (!state().session || !canEdit()) throw conflict()
      })
    },
    async leave() {
      assertLive()
      if (projected.isOwner || !api.members.leave) throw new CollaborationError('FORBIDDEN', '当前身份不能退出协作')
      if (leaveUncertain || connecting || leaveChecking) throw new CollaborationError('EDITOR_BUSY', '请先确认当前协作连接状态')
      const backupPending = () => { const record = copies?.current(); return !!record && (!record.result || !['DONE', 'FAILED'].includes(record.result.status)) }
      if (backupInFlight || backupPending())
        throw new CollaborationError('EDITOR_BUSY', '请先确认原备份结果，再退出协作')
      if (
        busy ||
        saving ||
        edited ||
        textSave ||
        parameters ||
        parameterDraft !== undefined ||
        journal.current() ||
        Object.keys(state().drafts).length ||
        pendingTools.size
      )
        throw new CollaborationError('EDITOR_BUSY', '请先完成或保留画布中尚未确认的修改')
      await api.ensureIdentity()
      assertLive()
      if (
        leaveUncertain ||
        connecting ||
        backupInFlight ||
        backupPending() ||
        busy ||
        saving ||
        edited ||
        textSave ||
        parameters ||
        parameterDraft !== undefined ||
        journal.current() ||
        Object.keys(state().drafts).length ||
        pendingTools.size
      )
        throw new CollaborationError('EDITOR_BUSY', '画布状态已变化，请先核对修改')
      try { storage.setItem(key + ':leave', 'pending') }
      catch { throw new CollaborationError('DRAFT_STORAGE_UNAVAILABLE', '无法保存退出状态，请检查本机存储后重试') }
      leaveUncertain = true
      online = false
      ++serial
      clearTimeout(timer)
      invalidateGestures()
      cancelAutoSave()
      presence?.dispose()
      channel.close()
      recovery.dispose()
      activity.clear()
      model.disconnected()
      publish()
      try { await api.members.leave() }
      catch { throw new CollaborationError('MEMBERSHIP_RESULT_UNKNOWN', '退出结果尚未确认，请核对退出状态，不要重复操作') }
      stop()
      owner.revoke(true)
      owner.notify()
      try { storage.removeItem(key + ':session'); storage.removeItem(key + ':leave') } catch { /* A denied canvas cannot resume the old session. */ }
    },
    async resolveLeave() {
      assertLive()
      if (!leaveUncertain || leaveChecking) throw new CollaborationError('READ_ONLY', '当前没有待确认的退出操作')
      leaveChecking = true
      try {
        await api.ensureIdentity()
        let snapshot: CanvasSnapshot
        try { snapshot = await api.read() }
        catch (error) {
          if (error instanceof CollaborationError && error.code === 'FORBIDDEN') {
            stop(); owner.revoke(true); owner.notify()
            try { storage.removeItem(key + ':session'); storage.removeItem(key + ':leave') } catch { /* A denied canvas cannot resume the old session. */ }
            return
          }
          throw error
        }
        requireSnapshot(snapshot, api, canvasId)
        if (snapshot.writeProtocol !== 'COLLAB') throw new CollaborationError('READ_ONLY', '画布协议已变化，请重新打开画布')
        model.installSnapshot(snapshot)
        throw new CollaborationError('MEMBERSHIP_RESULT_UNKNOWN', '目前仍有访问权限，原退出请求仍可能生效。请稍后再次核对')
      } finally { leaveChecking = false }
    },
    retry: refresh,
    async quota() {
      assertLive()
      const value = await api.quota()
      assertLive()
      return value
    },
  }
  function restore() {
    const leave = storage.getItem(key + ':leave')
    if (leave !== null && leave !== 'pending') throw new CollaborationError('DRAFT_DATA_INVALID', '本机退出状态无效，请先核对画布权限')
    leaveUncertain = leave === 'pending'
    const resume = storage.getItem(key + ':session')
    if (resume) {
      const input = JSON.parse(resume)
      if (!input || ![input.sessionId, input.clientId, input.requestId].every(item => typeof item === 'string' && item.length > 0 && item.length <= 64))
        throw new CollaborationError('DRAFT_DATA_INVALID', '本机编辑会话记录无效')
      sessions.restoreOnReload({
        sessionId: input.sessionId,
        sessionEpoch: decimal(input.sessionEpoch),
        clientId: input.clientId,
        requestId: input.requestId,
      })
    }
    // Saved text is user-copyable only. A new session cannot replay the old grant.
    parameterDraft = storage.getItem(parameterKey) ?? undefined
    if (parameterDraft !== undefined) parameterError = reviewParameters
    const raw = storage.getItem(key + ':draft')
    if (raw) {
      const input = JSON.parse(raw)
      if (!input || typeof input.id !== 'string' || typeof input.value !== 'string') throw new CollaborationError('DRAFT_DATA_INVALID', '本机文本草稿无效')
      model.restoreDraft({
        nodeId: input.id,
        baseRevision: decimal(input.revision),
        patch: { data: { value: input.value } },
        removePaths: [],
        conflict: false,
      })
    }
  }

  return {
    updateMembership: (active: boolean) => model.updateMembership(active), returnToPersonal,
    view,
    generation,
    agentProcesses,
    generationFor,
    groupsFor,
    editorsFor,
    graphFor,
    historyFor,
    ready,
    canEdit,
    refresh,
    recordRead,
    releaseView,
    stop,
    async start() {
      restore()
      generation.restore()
      agentProcesses.restore()
      window.addEventListener('online', wake)
      window.addEventListener('focus', wake)
      document.addEventListener('visibilitychange', visible)
      owner.update(initial)
      if (leaveUncertain) { model.disconnected(); publish(); return }
      await connect().catch((error) => {
        // Keep the confirmed graph visible while transient failures reconnect.
        if (stopped || !(error instanceof CollaborationError) || !error.retryable) throw error
      })
    },
    async agentPreflight(version: string, sessionId: string, check: () => void) {
      await exclusive(() => agentCommand(version, sessionId, check))
    },
    async agentGraph(
      action: GraphAction | GraphAction[],
      version: string,
      sessionId: string,
      requestId: string | undefined,
      check: () => void,
    ) {
      return exclusive(() => agentCommand(version, sessionId, check, action, requestId))
    },
    async write(id: string, changes: NodeChanges, version: string, sessionId: string, requestId: string | undefined, check: () => void) {
      return exclusive(() => save(id, changes, { version, sessionId, requestId, check }))
    },
  }
}
export type Collaboration = ReturnType<typeof createCollaboration>
