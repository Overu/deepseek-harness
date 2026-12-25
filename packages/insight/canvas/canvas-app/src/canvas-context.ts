import { createPointStoreApi, type PointStoreApi } from '../legacy/src/store/pointStore';
import { createWorkflowTabOwnership } from '../legacy/src/hooks/workflowTabOwnership';
import { createCanvasRunTracker } from './canvas-run-tracker';
import type { CanvasRunState } from '../../src/shared/canvas-run-protocol';
import { createCanvasGenerationMonitor } from './canvas-generation-monitor';
import { createCanvasEditorTimers } from './canvas-editor-timers';
import type { NativeUiFeedback } from './canvas-service-binding';
import { CanvasAgentError, type ErrorCode, type Failure, type FrameReadiness } from '../../src/shared/canvas-agent-protocol';
import { parseCanvasId } from '../../src/shared/protocol';
import { createFlowStoreApi, type FlowStoreApi } from '../legacy/src/store/flowStoreCore';
import { createCanvasVersionBarrier } from '../legacy/src/lib/canvasVersionBarrier';
import { restoreCanvasGraph } from '../legacy/src/components/canvasFlow/utils/virtualGraph'
import { sortNodesParentFirst } from '../legacy/src/components/canvasFlow/utils/autoLayout'
import { fetchSubscriptionModelMap, isToolUsable } from '../legacy/src/components/canvasFlow/utils/modelPermission'
import { fetchTone, getAllRule, type CanvasRequestOptions } from '../legacy/src/api/workflow';
import { createAgentEditGuard } from './agent-edit-guard';
import { loadNativeCanvas, loadNativeModels, loadNativeModelPermission, loadNativeToolPermission, isTrustedCanvasVersion, type CanvasMetadata } from './canvas-initialization';
import { createCollaboration, requireSnapshot, type Collaboration, type CanvasConnector } from './collaboration/runtime'
import { CollaborationError, type CanvasSnapshot } from './collaboration/protocol'
import type { CollaborationMembers } from './collaboration/members'
import { AUTH_EXPIRED_EVENT } from './auth-context';

export type Capability = 'read' | 'edit' | 'run';
export type CanvasContextReadiness = FrameReadiness;
export interface ContextInfo { canvasId: string; contextId: string; readiness: CanvasContextReadiness }
type StageName = 'graph' | 'models' | 'modelPermission' | 'toolPermission' | 'subscription' | 'persistence' | 'tones' | 'prices';
export interface InitializationStage {
  status: 'idle' | 'loading' | 'ready' | 'failed' | 'fallback';
  empty?: boolean;
  error?: Failure;
  replacedSubscriptionModel?: boolean;
}
export type CanvasInitialization = Record<StageName, InitializationStage>;
export interface CanvasContext {
  readonly collaboration?: Collaboration
  readonly members?: CollaborationMembers
  readonly usage?: NonNullable<CollaborationMembers['usage']>
  readonly canvasId: string;
  readonly contextId: string;
  readonly store: FlowStoreApi;
  readonly guard: ReturnType<typeof createAgentEditGuard>;
  readonly points: PointStoreApi;
  readonly timers: ReturnType<typeof createCanvasEditorTimers>;
  readonly monitor: ReturnType<typeof createCanvasGenerationMonitor>;
  readonly runs: ReturnType<typeof createCanvasRunTracker>;
  getRun(requestId: string): CanvasRunState | null;
  subscribeRun(requestId: string, listener: (state: CanvasRunState) => void): () => void;
  requestOptions(): CanvasRequestOptions;
  acquireOwnership(explicit?: boolean): Promise<void>;
  setFeedback(feedback?: NativeUiFeedback): void;
  readonly barrier: ReturnType<typeof createCanvasVersionBarrier>;
  initialize(capability: Capability, signal?: AbortSignal): Promise<ContextInfo>;
  verifyAssetImport(expectedVersion: string): Promise<void>
  reload(capability: Capability, signal?: AbortSignal): Promise<ContextInfo>;
  getInfo(): ContextInfo;
  getCanvasMetadata(): CanvasMetadata;
  getInitialization(): CanvasInitialization;
  subscribeReadiness(listener: (state: CanvasContextReadiness) => void): () => void;
  // Internal trusted controller input; never an Agent argument. Controller wiring is task 1.4.4.
  setOwnership(status: 'checking' | 'active' | 'inactive'): void;
  loadUiData(signal?: AbortSignal): Promise<void>;
  dispose(): void;
}

const failure = (code: ErrorCode, message: string): Failure => ({ code, message, retry: 'read_first' });
const errorFrom = (reason: Failure) => Object.assign(new CanvasAgentError(reason.code, reason.message), { requestPhase: 'not_sent' });
const authError = (error: any) => error?.status === 401 || error?.status === 403 || ['USER_SESSION_EXPIRED', 'USER_NOT_LOGIN', -1].includes(error?.code);
const message = (error: any, fallback: string) => typeof error?.message === 'string' ? error.message : typeof error?.msg === 'string' ? error.msg : fallback;

function waitForCaller<T>(promise: Promise<T>, signal?: AbortSignal, reason = failure('CANCELLED_BEFORE_DISPATCH', '调用方已停止等待画布准备')): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    // The shared work may have rejected synchronously while revoking authentication.
    void promise.catch(() => undefined);
    return Promise.reject(errorFrom(reason));
  }
  return new Promise<T>((resolve, reject) => {
    const cancel = () => { reject(errorFrom(reason)); };
    signal.addEventListener('abort', cancel, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

export function createCanvasContext(
  canvasId: string,
  points = createPointStoreApi(
    () => canvasId,
    () => ({ silentError: true }),
  ),
  connector?: CanvasConnector,
): CanvasContext {
  if (!parseCanvasId(canvasId)) throw errorFrom(failure('INVALID_ARGUMENT', '画布 ID 无效'));
  const contextId = crypto.randomUUID();
  const api = connector?.createCanvasApi(canvasId)
  let collaboration: Collaboration | undefined
  let isOwner = false
  let checkingMembers = false
  let queuedMembershipCheck = false
  let membershipTimer: ReturnType<typeof setInterval> | undefined
  let blocked = false
  let denied = false
  const runs = createCanvasRunTracker(canvasId);
  const guard = createAgentEditGuard(); const barrier = createCanvasVersionBarrier();
  const timers = createCanvasEditorTimers(guard);
  let feedback: NativeUiFeedback | undefined;
  let ownershipController: ReturnType<typeof createWorkflowTabOwnership> | undefined;
  let disposed = false; let authorized = true; let epoch = 0;
  let ownership: 'checking' | 'active' | 'inactive' = 'checking';
  let graphLoaded = false; let loadedWritable = false; let initialized = false; let preparing = false;
  let loadFailure: Failure | undefined;
  let controller = new AbortController();
  let preparation: Promise<void> | null = null; let uiData: Promise<void> | null = null;
  let ownershipPreparation: Promise<void> | null = null;
  let metadata: CanvasMetadata = { name: '', temp: false, thumbnailUrl: '', templateId: 0 };
  const stages: CanvasInitialization = {
    graph: { status: 'idle' }, models: { status: 'idle' }, modelPermission: { status: 'idle' },
    toolPermission: { status: 'idle' }, subscription: { status: 'idle' }, persistence: { status: 'idle' },
    tones: { status: 'idle' }, prices: { status: 'idle' },
  };
  const listeners = new Set<(state: CanvasContextReadiness) => void>();
  const store = createFlowStoreApi({ guard, barrier, requireConfirmedNativeVersion: true, isContextActive: () => !blocked && !collaboration && !disposed && authorized && ownership === 'active',
    beforeNativeWrite: api ? verifyPersonalProtocol : undefined,
    feedback: { error: message => feedback?.error(message), showCapacityLimit: () => feedback?.showCapacityLimit() },
    requestOptions: () => ({ silentError: true, onAuthExpired: invalidateAuth, onCanvasLoadError: () => feedback?.notifyCanvasLoadError() }),
  });
  store.setState({ canvasId, readOnly: true });

  const assertAlive = (expectedEpoch = epoch) => {
    if (disposed || expectedEpoch !== epoch) throw errorFrom(failure('FRAME_GONE', '目标画布上下文已失效'));
    if (denied) throw errorFrom(failure('READ_REJECTED', '当前账号没有画布访问权限'))
    if (!authorized) throw errorFrom(failure('AUTH_REQUIRED', '请在桌面客户端重新登录'));
  };
  const generationReady = () => [stages.models, stages.modelPermission].every(stage => stage.status === 'ready');
  const configurationReady = () => [stages.models, stages.modelPermission, stages.toolPermission].every(stage => stage.status === 'ready');
  const configurationFailure = () => [stages.models, stages.modelPermission, stages.toolPermission].find(stage => stage.error)?.error
    ?? failure('CONFIGURATION_ERROR', '当前没有可用的生成模型配置');
  const hasModels = () => Object.values(store.getState().modelsMap).some(value => Array.isArray(value) && value.length > 0);
  const getInfo = (): ContextInfo => {
    const state = store.getState();
    const version = isTrustedCanvasVersion(state.versionNumber) ? String(state.versionNumber) : null;
    let phase: FrameReadiness['phase'] = preparing ? 'loading' : graphLoaded ? 'ready' : initialized ? 'failed' : 'loading';
    let reason: Failure | undefined = loadFailure;
    if (disposed) { phase = 'disposed'; reason = failure('FRAME_GONE', '目标画布上下文已销毁'); }
    else if (denied) { phase = 'failed'; reason = failure('READ_REJECTED', '当前账号没有画布访问权限') }
    else if (!authorized) { phase = 'failed'; reason = failure('AUTH_REQUIRED', '请在桌面客户端重新登录'); }
    else if (ownership !== 'active' && graphLoaded && !preparing) { phase = 'inactive'; reason = failure('FRAME_INACTIVE', ownershipController?.getReason() ?? '画布尚未获得原生编辑所有权'); }
    else if (blocked) { reason = failure('READ_ONLY', '画布协议已变化，请重新打开画布') }
    else if (collaboration && graphLoaded && !preparing) {
      if (!collaboration.ready()) reason = failure('FRAME_NOT_READY', '等待协同连接恢复')
      else if (!collaboration.canEdit()) reason = failure('READ_ONLY', '协同画布暂不可写，请核对权限和待确认的操作')
    }
    else if (!reason && graphLoaded && !preparing) {
      if (state.agentPersistenceIssue) reason = state.agentPersistenceIssue;
      else if (state.versionConflict || barrier.isUncertain()) reason = failure('VERSION_CONFLICT', '画布版本未确认，请权威刷新');
      else if (!version) reason = failure('VERSION_UNAVAILABLE', '画布缺少可信版本');
      else if (!loadedWritable) reason = failure('FRAME_NOT_READY', '获得所有权后需要权威刷新画布');
      else if (!configurationReady() || !hasModels()) reason = configurationFailure();
    }
    const read = graphLoaded && !preparing && !disposed && authorized;
    if (collaboration) return { canvasId, contextId, readiness: { phase, version, capabilities: {
      read, edit: read && !blocked && ownership === 'active' && collaboration.canEdit(),
      run: read && !blocked && ownership === 'active' && collaboration.generation.canExecute() && generationReady() && hasModels(),
    }, ...(reason ? { reason } : {}) } }
    const edit = read && !blocked && ownership === 'active' && loadedWritable && version !== null && !loadFailure
      && !state.readOnly && !state.agentPersistenceIssue && !state.versionConflict && !barrier.isUncertain();
    return { canvasId, contextId, readiness: { phase, capabilities: { read, edit, run: edit && generationReady() && hasModels() }, version, ...(reason ? { reason: { ...reason } } : {}) } };
  };
  const publish = () => {
    const snapshot = getInfo().readiness;
    listeners.forEach(listener => {
      try { listener(snapshot); }
      catch (error) { console.error('Canvas readiness subscriber failed:', error); }
    });
  };
  let monitor: ReturnType<typeof createCanvasGenerationMonitor>;
  const unsubscribeStore = store.subscribe(() => { publish(); if (!preparing && !collaboration) monitor?.reconcile() })
  const invalidateAuth = (event?: Event) => {
    if (disposed || !authorized) return;
    if (membershipTimer) stopWatching()
    runs.monitoringUnknown({ code: 'AUTH_REQUIRED', message: '登录已失效，生成结果尚未确认', retry: 'never_auto' });
    collaboration?.stop()
    authorized = false
    store.setState({ nodes: [], edges: [], versionNumber: undefined })
    loadedWritable = false; store.getState().actions.setReadOnly(true); controller.abort(); timers.dispose(); monitor?.stop(); points.getState().actions.resetUserPoint('session-invalidated'); feedback?.notifyAuthExpired(); publish()
    if (!event && typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  };
  if (typeof window !== 'undefined') window.addEventListener(AUTH_EXPIRED_EVENT, invalidateAuth);
  monitor = createCanvasGenerationMonitor(store, barrier, points, invalidateAuth, {
    onObservation: observation => runs.observe(observation),
    onMonitorError: (_error, attempts) => { if (attempts >= 6) runs.monitoringUnknown({ code: 'READ_TIMEOUT', message: '生成结果监控暂不可用，后端状态未确认，请勿再次生成', retry: 'never_auto' }); },
  });
  const options = (): CanvasRequestOptions => ({ signal: controller.signal, silentError: true, onAuthExpired: invalidateAuth, onCanvasLoadError: () => feedback?.notifyCanvasLoadError() });
  const requireCapability = (capability: Capability): ContextInfo => {
    assertAlive();
    const info = getInfo();
    if (!info.readiness.capabilities[capability]) throw errorFrom(info.readiness.reason ?? failure('FRAME_NOT_READY', '画布尚未准备完成'));
    return info;
  };

  function revokeAccess(forbidden: boolean) {
    if (!forbidden) return invalidateAuth()
    if (membershipTimer) stopWatching()
    denied = true
    authorized = false
    collaboration?.stop()
    monitor.stop()
    timers.dispose()
    controller.abort()
    store.setState({ nodes: [], edges: [], readOnly: true, versionNumber: undefined })
  }

  function checkAccountFailure(error: unknown) {
    if (!(error instanceof CollaborationError)) return
    if (error.code === 'FORBIDDEN') revokeAccess(true)
    else if (['ACTOR_CHANGED', 'AUTH_REQUIRED', 'USER_SESSION_EXPIRED', 'USER_NOT_LOGIN', 'UNAUTHENTICATED'].includes(error.code)) invalidateAuth()
  }

  function canSwitchProtocol() {
    const state = store.getState()
    return !disposed && authorized && ownership === 'active' && graphLoaded && !preparing
      && !guard.isEditorBusy() && !guard.isOperationBusy() && !state.actions.hasPendingMutations()
      && !state.agentPersistenceIssue && !state.versionConflict && !barrier.isUncertain() && state.status !== 'RUNNING'
  }

  function stopWatching() {
    clearInterval(membershipTimer)
    membershipTimer = undefined
    window.removeEventListener('focus', refreshMembers)
    document.removeEventListener('visibilitychange', refreshMembers)
  }

  // Membership changes need not advance the graph version. Only the owner can change protocols.
  async function refreshMembers() {
    if (!api || !isOwner || disposed || !authorized || !graphLoaded || preparing || ownership !== 'active') return
    if (checkingMembers) { queuedMembershipCheck = true; return }
    checkingMembers = true
    const generation = epoch
    const shared = collaboration
    try {
      const current = await api.readState()
      if (
        queuedMembershipCheck ||
        generation !== epoch ||
        shared !== collaboration ||
        !authorized ||
        disposed ||
        current.canvasId !== canvasId
      )
        return
      shared?.updateMembership(current.collaborationActive)
      if (!canSwitchProtocol()) return
      if (!shared) {
        if (current.writeProtocol === 'COLLAB' || current.collaborationActive) await reload('read')
        return
      }
      if (current.collaborationActive || (current.writeProtocol === 'COLLAB' && current.personalHandoffReady !== true)) return
      await guard.run(async () => {
        const release = barrier.beginMutation()
        try {
          await barrier.waitPollingIdle()
          assertAlive(generation)
          guard.assertOperationActive()
          if (shared !== collaboration || preparing || queuedMembershipCheck || ownership !== 'active') return
          const latest = await shared.returnToPersonal(current.writeProtocol)
          if (!latest) return
          assertAlive(generation)
          installPersonal(latest)
        } finally { release() }
      }, store.getState().actions.awaitMutationsIdle)
    } catch (error) {
      // A failed projection never authorizes a legacy write. The queue also checks at dispatch.
      if (!disposed && authorized && generation === epoch) checkAccountFailure(error)
    } finally {
      checkingMembers = false
      if (queuedMembershipCheck) { queuedMembershipCheck = false; void refreshMembers() }
    }
  }

  function watchMembership() {
    if (!api || disposed || !authorized || !isOwner) return
    window.addEventListener('focus', refreshMembers)
    document.addEventListener('visibilitychange', refreshMembers)
    if (!membershipTimer) membershipTimer = setInterval(refreshMembers, 30_000)
  }

  async function ownerRequest<T>(work: () => Promise<T>, invite = false) {
    const generation = epoch
    const check = () => {
      assertAlive(generation)
      if (!isOwner || ownership !== 'active' || !graphLoaded || preparing || blocked)
        throw errorFrom(failure('READ_ONLY', '当前画布不可管理协作'))
    }
    check()
    try {
      await api!.ensureIdentity()
      check()
      if (invite && !collaboration && !canSwitchProtocol())
        throw errorFrom(failure('EDITOR_BUSY', '请先完成当前编辑并确认保存，再邀请协作者'))
      const result = await work()
      check()
      return result
    } catch (error) {
      if (!(error instanceof CollaborationError && error.code === 'FORBIDDEN')) checkAccountFailure(error)
      throw error
    }
  }
  const usage: CollaborationMembers['usage'] = api && (async (subject, cursor) => {
    const generation = epoch
    assertAlive(generation)
    await api.ensureIdentity()
    assertAlive(generation)
    const actualSubject = isOwner ? subject : api.identity().userId
    const page = await api.members.usage!(actualSubject, cursor)
    assertAlive(generation)
    if (page.canvas_id !== canvasId || page.subject_user_id !== (actualSubject ?? null))
      throw new CollaborationError('INVALID_PROTOCOL', '赛点明细范围已变化，请重新读取')
    return page
  })
  const members: CollaborationMembers | undefined = api && {
    currentInvitation: () => ownerRequest(() => api.members.currentInvitation(), true),
    invite: input => ownerRequest(() => api.members.invite(input), true),
    list: cursor => ownerRequest(() => api.members.list(cursor)),
    remove: async (userId) => { await ownerRequest(() => api.members.remove!(userId)); void refreshMembers() },
    quota: (userId, preview) => ownerRequest(() => api.members.quota!(userId, preview)),
    updateQuota: (member, quotaMode, limitPoints, version) =>
      ownerRequest(() => api.members.updateQuota!(member, quotaMode, limitPoints, version)),
    usage,
    watch: () => { watchMembership(); void refreshMembers() },
  }

  async function verifyPersonalProtocol() {
    if (!api) return
    assertAlive()
    try {
      const current = await api.readState()
      assertAlive()
      if (current.writeProtocol !== 'LEGACY' || current.collaborationActive || current.personalHandoffReady === false) {
        blocked = true
        store.getState().actions.setReadOnly(true)
        throw errorFrom(failure('READ_ONLY', '画布协议已变化，请重新打开画布'))
      }
    } catch (error) {
      checkAccountFailure(error)
      throw error
    }
  }

  async function verifyAssetImport(expectedVersion: string): Promise<void> {
    const check = () => {
      const readiness = getInfo().readiness
      if (collaboration) throw errorFrom(failure('UNSUPPORTED_NODE', '当前画布暂不支持导入素材，请在画布窗口操作'))
      if (!readiness.capabilities.edit) throw errorFrom(readiness.reason ?? failure('READ_ONLY', '画布暂不可编辑'))
      if (readiness.version !== expectedVersion) throw errorFrom(failure('VERSION_CONFLICT', '画布版本已变化，请先读取核对'))
      if (guard.isEditorBusy() || guard.isOperationBusy() || store.getState().actions.hasPendingMutations())
        throw errorFrom(failure('EDITOR_BUSY', '画布正在编辑或保存，请完成后再导入素材'))
    }
    check()
    await verifyPersonalProtocol()
    check()
  }

  async function loadConfiguration(currentEpoch: number, requestOptions: CanvasRequestOptions) {
    stages.models = stages.modelPermission = stages.toolPermission = { status: 'loading' }; publish()
    const configured = await Promise.allSettled([
      loadNativeModels(requestOptions), loadNativeModelPermission(requestOptions), loadNativeToolPermission(requestOptions),
    ]); assertAlive(currentEpoch)
    const keys = ['models', 'modelPermission', 'toolPermission'] as const
    configured.forEach((result, index) => {
      const key = keys[index]
      if (result.status === 'fulfilled') stages[key] = { status: 'ready' }
      else {
        if (authError(result.reason)) invalidateAuth()
        stages[key] = { status: 'failed', error: failure('CONFIGURATION_ERROR', message(result.reason, '配置加载失败')) }
      }
    }); assertAlive(currentEpoch)
    const models = configured[0].status === 'fulfilled' ? configured[0].value : null
    const modelPermission = configured[1].status === 'fulfilled' ? configured[1].value : null
    const toolPermission = configured[2].status === 'fulfilled' ? configured[2].value : null
    if (models) stages.models.empty = !Object.values(models.modelsMap).some(value => Array.isArray(value) && value.length > 0)
    store.getState().actions.setModelsMap(models?.modelsMap ?? {})
    store.getState().actions.setModelMaxPromptMap(models?.modelMaxPromptMap ?? {})
    store.getState().actions.setModelNodePermission(modelPermission)
    store.getState().actions.setToolNodePermission(toolPermission)
    return { modelPermission }
  }

  // The v2 read already contains the authoritative graph, native version and metadata.
  // Keep the resident catalog and local selection. Switching protocols must never save a migration.
  function installPersonal(snapshot: CanvasSnapshot) {
    const local = store.getState()
    const selectedNodes = new Set(local.nodes.filter(node => node.selected).map(node => node.id))
    const selectedEdges = new Set(local.edges.filter(edge => edge.selected).map(edge => edge.id))
    const graph = structuredClone(snapshot.graph)
    for (const node of [...graph.nodes, ...graph.virtualNodes ?? []]) node.selected = selectedNodes.has(node.id)
    for (const edge of [...graph.edges, ...graph.virtualEdges ?? []]) edge.selected = selectedEdges.has(edge.id)
    const taskStatus = snapshot.taskStatus ?? ''
    metadata = { name: snapshot.name, temp: snapshot.temp === true, thumbnailUrl: snapshot.thumbnailUrl ?? '', templateId: snapshot.templateId ?? 0 }
    preparing = true
    ++epoch
    uiData = null
    try {
      store.setState({ undoStack: [], redoStack: [] })
      local.actions.init({ ...metadata, data: JSON.stringify(graph), taskStatus, versionNumber: snapshot.versionNumber },
        undefined, { persistMediaInitialization: false })
      stages.graph = { status: 'ready', empty: !store.getState().nodes.length }
      stages.persistence = { status: 'ready' }
      runs.observe({ version: String(snapshot.versionNumber), taskStatus, nodes: store.getState().nodes })
      collaboration = undefined
      loadedWritable = ownership === 'active'
      local.actions.setReadOnly(!loadedWritable)
    } finally {
      preparing = false
      publish()
      if (!collaboration) monitor.reconcile()
    }
  }

  async function prepare(reload: boolean): Promise<void> {
    const currentEpoch = ++epoch;
    controller.abort(); controller = new AbortController(); uiData = null;
    preparing = true; loadFailure = undefined; publish();
    const requestOptions = options();
    const savedIssue = store.getState().agentPersistenceIssue;
    const savedConflict = store.getState().versionConflict;
    try {
      stages.graph = { status: 'loading' };
      if (api && connector) {
        const snapshot = await api.read()
        assertAlive(currentEpoch)
        requireSnapshot(snapshot, api, canvasId)
        isOwner = snapshot.isOwner
        if (snapshot.writeProtocol === 'COLLAB') {
          // reload() holds the edit guard and polling barrier while the legacy surface unmounts.
          if (graphLoaded && !collaboration && (savedIssue || savedConflict || barrier.isUncertain()
            || store.getState().actions.hasPendingMutations() || store.getState().status === 'RUNNING')) {
            blocked = true
            store.getState().actions.setReadOnly(true)
            throw errorFrom(failure('READ_ONLY', '画布已启用协同，请先核对未确认的个人修改'))
          }
          if (!isOwner) stopWatching()
          blocked = false
          monitor.stop()
          collaboration?.stop()
          collaboration = createCollaboration(api, connector, snapshot, {
            active: () => !disposed && authorized && ownership === 'active' && !blocked,
            notify: publish, refreshMembership: refreshMembers, revoke: revokeAccess, tracker: runs,
            balance() {
              if (snapshot.isOwner && !disposed && authorized && currentEpoch === epoch) void points.getState().actions.updateUserPoint()
            },
            requireTool(type) {
              if (stages.toolPermission.status !== 'ready') throw errorFrom(configurationFailure())
              if (!isToolUsable(store.getState().toolNodePermission, type))
                throw new CanvasAgentError('READ_ONLY', '当前账号没有此工具的使用权限')
            },
            catalog: () => {
              if (!generationReady()) throw errorFrom(configurationFailure())
              return store.getState()
            },
            update(next) {
              if (disposed || !authorized || currentEpoch !== epoch) return
              const { nodes, edges } = restoreCanvasGraph(next.graph)
              metadata = { ...metadata, name: next.name }
              // Selection belongs to this desktop and controls the host's conversation attachments.
              const local = store.getState()
              const selectedNodes = new Set(local.nodes.filter(node => node.selected).map(node => node.id))
              const selectedEdges = new Set(local.edges.filter(edge => edge.selected).map(edge => edge.id))
              // Never give mutable React Flow nodes a reference into the confirmed graph.
              store.setState({ readOnly: true, versionNumber: next.collaborationVersion,
                nodes: sortNodesParentFirst(structuredClone(nodes.map(node => ({
                  ...node, selected: selectedNodes.has(node.id), data: { taskInfo: {}, params: {}, ...node.data },
                })))),
                edges: structuredClone(edges.map(edge => ({ ...edge, selected: selectedEdges.has(edge.id) }))),
              })
            },
          })
          // A collaborative snapshot already owns node content. Only load the native model catalog.
          await Promise.all([collaboration.start(), loadConfiguration(currentEpoch, requestOptions)])
          assertAlive(currentEpoch)
          stages.graph = { status: 'ready', empty: !store.getState().nodes.length }
          stages.persistence = { status: 'ready' }
          graphLoaded = true; loadedWritable = ownership === 'active'
          watchMembership()
          return
        }
      }
      const row = await loadNativeCanvas(canvasId, requestOptions); assertAlive(currentEpoch);
      stages.graph = { status: 'ready', empty: JSON.parse(row.data).nodes.length === 0 };
      const { modelPermission } = await loadConfiguration(currentEpoch, requestOptions)
      assertAlive(currentEpoch)
      stages.subscription = { status: 'loading' }; publish();
      let fallbackMap: Record<string, string> = {};
      try {
        fallbackMap = await fetchSubscriptionModelMap({ signal: controller.signal }); assertAlive(currentEpoch);
        stages.subscription = { status: 'ready', empty: Object.keys(fallbackMap).length === 0 };
      } catch (error) {
        assertAlive(currentEpoch);
        stages.subscription = { status: 'fallback', error: failure('CONFIGURATION_ERROR', message(error, '订阅映射不可用，沿用空映射')) };
      }
      assertAlive(currentEpoch);
      // Optional configuration outages must not block ordinary edits on a confirmed graph.
      // Keep the existing recovery fence when a prior save or polling version is uncertain.
      if (reload && !configurationReady() && (savedIssue || savedConflict || barrier.isUncertain())) throw errorFrom(configurationFailure());
      if (reload && isTrustedCanvasVersion(row.versionNumber)) barrier.consumeUncertain();
      blocked = false
      const persist = ownership === 'active' && isTrustedCanvasVersion(row.versionNumber) && configurationReady();
      store.getState().actions.setReadOnly(ownership !== 'active' || !isTrustedCanvasVersion(row.versionNumber));
      stages.persistence = { status: 'loading' };
      // Reset undo history only after authoritative row/configuration validation.
      if (reload) store.setState({ undoStack: [], redoStack: [] });
      stages.graph.replacedSubscriptionModel = store.getState().actions.init(row, configurationReady() ? { modelNodePermission: modelPermission, subscriptionFallbackMap: fallbackMap } : undefined,
        { persistMediaInitialization: persist });
      if ((!configurationReady() || !isTrustedCanvasVersion(row.versionNumber)) && (savedIssue || savedConflict)) {
        store.setState({ agentPersistenceIssue: savedIssue, versionConflict: savedConflict });
      }
      await store.getState().actions.awaitMutationsIdle(); assertAlive(currentEpoch);
      const issue = store.getState().agentPersistenceIssue;
      stages.persistence = issue ? { status: 'failed', error: { ...issue } } : { status: 'ready' };
      if (isTrustedCanvasVersion(row.versionNumber)) runs.observe({ version: String(row.versionNumber), taskStatus: row.taskStatus, nodes: JSON.parse(row.data).nodes });
      graphLoaded = true; loadedWritable = ownership === 'active';
      metadata = { name: row.name, temp: row.temp, thumbnailUrl: row.thumbnailUrl, templateId: row.templateId };
      if (isOwner) watchMembership()
    } catch (error) {
      if (disposed || currentEpoch !== epoch) throw error;
      checkAccountFailure(error)
      if (authError(error)) invalidateAuth();
      loadFailure = error instanceof CanvasAgentError ? failure(error.code, error.message)
        : failure('FRAME_NOT_READY', message(error, '画布初始化失败'));
      if (denied) loadFailure = failure('READ_REJECTED', '当前账号没有画布访问权限')
      else if (!authorized) loadFailure = failure('AUTH_REQUIRED', '请在桌面客户端重新登录')
      if (stages.graph.status === 'loading') stages.graph = { status: 'failed', error: loadFailure };
      throw errorFrom(loadFailure);
    } finally {
      if (currentEpoch === epoch && !disposed) { preparing = false; initialized = true; publish(); if (!collaboration) monitor.reconcile() }
    }
  }

  async function initialize(capability: Capability, signal?: AbortSignal): Promise<ContextInfo> {
    assertAlive();
    if (signal?.aborted) throw errorFrom(failure('CANCELLED_BEFORE_DISPATCH', '调用方已停止等待画布准备'));
    if (!initialized && !preparation) {
      preparation = prepare(false);
      // Every caller owns its wait; only context disposal/auth invalidation aborts shared preparation.
      preparation.catch(() => undefined);
    }
    if (preparation && preparing) {
      try {
        await waitForCaller(waitForCaller(preparation, controller.signal, failure('FRAME_GONE', '画布准备已中止')), signal);
      } catch (error) { assertAlive(); throw error; }
    }
    if (api && graphLoaded) {
      try { await waitForCaller(api.ensureIdentity(), signal) }
      catch (error) { checkAccountFailure(error); throw error }
    }
    return requireCapability(capability);
  }

  async function reload(capability: Capability, signal?: AbortSignal): Promise<ContextInfo> {
    assertAlive();
    if (signal?.aborted) throw errorFrom(failure('CANCELLED_BEFORE_DISPATCH', '调用方已停止等待画布准备'));
    if (collaboration && !preparing && graphLoaded) {
      await waitForCaller(collaboration.refresh(), signal)
      loadedWritable = ownership === 'active'
      return requireCapability(capability)
    }
    if (preparing || store.getState().actions.hasPendingMutations()) throw errorFrom(failure('EDITOR_BUSY', '画布正在准备或保存，请完成后刷新'));
    const operation = guard.run(async () => {
      const release = barrier.beginMutation();
      try {
        await barrier.waitPollingIdle(); assertAlive();
        store.getState().actions.invalidateMediaDimensionRequests(store.getState().nodes.map(node => node.id));
        preparation = prepare(true);
        try { await waitForCaller(preparation, controller.signal, failure('FRAME_GONE', '画布刷新已中止')); }
        catch (error) { assertAlive(); throw error; }
        return requireCapability(capability);
      } finally { release(); }
    }, store.getState().actions.awaitMutationsIdle);
    return waitForCaller(operation, signal);
  }

  async function loadUiData(signal?: AbortSignal): Promise<void> {
    assertAlive();
    if (signal?.aborted) throw errorFrom(failure('CANCELLED_BEFORE_DISPATCH', '调用方已停止等待画布准备'));
    if (!graphLoaded || preparing) throw errorFrom(failure('FRAME_NOT_READY', '请先初始化画布'));
    if (!uiData) {
      const currentEpoch = epoch; const requestOptions = options();
      stages.tones = stages.prices = { status: 'loading' };
      uiData = Promise.allSettled([fetchTone(requestOptions), getAllRule(requestOptions)]).then(results => {
        assertAlive(currentEpoch);
        results.forEach((result, index) => {
          const key = index === 0 ? 'tones' : 'prices';
          if (result.status === 'fulfilled' && result.value.code === 'SUCCESS' && Array.isArray(result.value.data)) {
            const data = result.value.data;
            if (index === 0) store.getState().actions.setCustomToneList(data.map((item: any) => ({ value: item.voiceId, label: item.name })));
            else store.getState().actions.setPointList(data);
            stages[key] = { status: 'ready', empty: data.length === 0 };
          } else {
            const error = result.status === 'rejected' ? result.reason : result.value;
            if (authError(error)) invalidateAuth();
            stages[key] = { status: 'failed', error: failure('CONFIGURATION_ERROR', message(error, '辅助配置加载失败')) };
          }
        }); assertAlive(currentEpoch); publish();
      });
    }
    return waitForCaller(uiData, signal);
  }

  return {
    get collaboration() { return collaboration },
    get members() { return isOwner && authorized && !disposed ? members : undefined },
    get usage() { return authorized && !disposed ? usage : undefined },
    canvasId,
    contextId,
    store,
    guard,
    barrier,
    points,
    timers,
    monitor,
    runs,
    getRun: runs.get,
    subscribeRun: runs.subscribe,
    requestOptions: options,
    initialize,
    verifyAssetImport,
    reload,
    getInfo,
    loadUiData,
    setFeedback: value => { feedback = value; },
    acquireOwnership: async (explicit = false) => {
      assertAlive();
      if (ownershipPreparation) return ownershipPreparation;
      ownershipPreparation = (async () => {
        const wasInactive = ownershipController?.getStatus() === 'inactive';
        ownershipController ??= createWorkflowTabOwnership(canvasId, status => {
          ownership = status;
          if (status !== 'active') { loadedWritable = false; store.getState().actions.setReadOnly(true); }
          publish();
        }, true, () => {
          const state = store.getState();
          if (preparing || guard.isOperationBusy() || state.actions.hasPendingMutations() || state.agentPersistenceIssue || state.versionConflict || barrier.isUncertain()) return false;
          try { guard.assertOperationActive(); return true; } catch { return false; }
        });
        await ownershipController.ready;
        if (explicit) await ownershipController.claim();
        else if (wasInactive) await ownershipController.recheck();
        assertAlive();
        const state = store.getState();
        if (ownership === 'active' && graphLoaded && !loadedWritable && !preparing && !state.agentPersistenceIssue && !state.versionConflict && !barrier.isUncertain()) await reload('read');
      })().finally(() => { ownershipPreparation = null; });
      return ownershipPreparation;
    },
    getCanvasMetadata: () => { assertAlive(); return { ...metadata }; },
    getInitialization: () => Object.fromEntries(Object.entries(stages).map(([key, stage]) => [key, { ...stage, ...(stage.error ? { error: { ...stage.error } } : {}) }])) as CanvasInitialization,
    subscribeReadiness: listener => {
      listener(getInfo().readiness);
      if (disposed) return () => undefined;
      listeners.add(listener); return () => { listeners.delete(listener); };
    },
    setOwnership: status => {
      assertAlive(); ownership = status;
      if (status !== 'active') { loadedWritable = false; store.getState().actions.setReadOnly(true); }
      publish();
    },
    dispose: () => {
      if (disposed) return;
      if (membershipTimer) stopWatching()
      collaboration?.stop(); runs.dispose(); disposed = true; epoch++; controller.abort(); timers.dispose(); monitor.stop()
      const idle = store.getState().actions.awaitMutationsIdle();
      void idle.then(() => ownershipController?.dispose(), () => ownershipController?.dispose());
      guard.dispose(); unsubscribeStore(); feedback = undefined;
      if (typeof window !== 'undefined') window.removeEventListener(AUTH_EXPIRED_EVENT, invalidateAuth);
      store.getState().actions.reset(); publish(); listeners.clear();
    },
  };
}
