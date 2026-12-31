import { CanvasAgentError, MAX_NODE_IDS, type GenerationCounts } from '../../../src/shared/canvas-agent-protocol'
import { isGenerationCounts } from '../../../src/shared/canvas-generation-counts'
import { canRunAgentGeneration } from '../agent-generation-policy'
import type { createCanvasRunTracker } from '../canvas-run-tracker'
import type { CollaborationState } from './model'
import { canonicalJson, CollaborationError, decimal, type CanvasNode, type SessionIdentity } from './protocol'
import { isIntent, runFinished, runTerminal, type RunAccepted, type RunApi, type RunIntent, type RunQuote } from './runs'
import type { CollaborationView, RunDisplay } from './view'
import { formalChoices, planSeedanceFormal, readSharedSeedanceDraft, type FormalAction } from './seedanceFormal'
import type { ModelCatalog } from './nativeMedia'

type Target = { nodeId: string; requestId: string; generation: GenerationCounts }
type RecordData = {
  intent: RunIntent
  requests: Target[]
  sessionId: string
  taskId?: string
  affectedIds?: string[]
  effectiveMismatch?: boolean
}
type RunPlan = { targets: string[]; strategy: 'single' | 'total'; groupId?: string; lockIds: string[] }
type Follow = RecordData & { display: RunDisplay; accepted?: RunAccepted; sending?: boolean; release?: () => Promise<void> }
type Runtime = {
  state(): CollaborationState
  viewStamp(): number
  active(): boolean
  canEdit(): boolean
  connected(): boolean
  exclusive<T>(action: () => Promise<T>): Promise<T>
  editor(): Promise<SessionIdentity>
  reserve(ids: string[], session: SessionIdentity, check: () => void): Promise<{ verify(): void; release(): Promise<void> }>
  balance(): void
  refresh(): Promise<void>
  notify(): void
  onError(error: unknown): void
  tracker: ReturnType<typeof createCanvasRunTracker>
  catalog?(): ModelCatalog
  commitFormal?(action: FormalAction, version: string, verify: () => void): Promise<string>
}
const changed = () => new CollaborationError('VERSION_CONFLICT', '画布、会话或报价已变化，请重新试算')
const unavailable = () => new CollaborationError('DRAFT_STORAGE_UNAVAILABLE', '无法核对本机生成记录，请保留本机数据并检查存储空间')
const invalidQuote = () => new CollaborationError('QUOTE_UNAVAILABLE', '当前报价无法提交，请确认提示词、拥有者余额和成员额度')
const taskInfo = (node?: CanvasNode) => {
  const info = node?.data.taskInfo
  if (info && typeof info === 'object' && !Array.isArray(info)) return info
}
const statusOf = (node?: CanvasNode) => typeof taskInfo(node)?.status === 'string' ? String(taskInfo(node)?.status).toLowerCase() : ''
const phases: Record<string, RunDisplay['phase']> = { SUCCEEDED: 'succeeded', PARTIAL_SUCCEEDED: 'partial', FAILED: 'failed', CANCELLED: 'cancelled' }
function parseRecord(raw: string): RecordData {
  const value = JSON.parse(raw) as RecordData
  if (!value || !isIntent(value.intent) || typeof value.sessionId !== 'string' || !Array.isArray(value.requests) ||
    (value.requests.length && (!value.sessionId || value.requests.length !== value.intent.payload.targetNodeIds.length)) ||
    value.requests.some(item => !item || typeof item.requestId !== 'string' || !item.requestId || item.requestId.length > 200 ||
      !value.intent.payload.targetNodeIds.includes(item.nodeId) || !isGenerationCounts(item.generation)))
    throw unavailable()
  if (value.affectedIds !== undefined && (!Array.isArray(value.affectedIds) || !value.affectedIds.length ||
    value.affectedIds.length > 512 || value.affectedIds.some(id => typeof id !== 'string' || !id) ||
    new Set(value.affectedIds).size !== value.affectedIds.length)) throw unavailable()
  if (value.effectiveMismatch !== undefined && typeof value.effectiveMismatch !== 'boolean') throw unavailable()
  if (value.intent.payload.groupId && !value.affectedIds) throw unavailable()
  if (value.taskId !== undefined) decimal(value.taskId)
  return value
}

/** The resident canvas serializes dispatch with edits and keeps following tasks after the view detaches. */
export function createGeneration(api: RunApi | undefined, storage: Storage, prefix: string, runtime: Runtime) {
  const active = new Map<string, Follow>()
  const completed = new Map<string, RunDisplay>()
  const approvals = new Map<string, { id: string; quote: RunQuote; epoch: number; checkLease: () => void }>()
  let epoch = 0
  let storageError = false
  let checking: Promise<void> | undefined
  const key = (id: string) => prefix + id
  const canExecute = () => !!api && !storageError && runtime.canEdit() && runtime.state().snapshot?.permissions.canExecute === true
  const displays = () => [...new Set(completed.values()), ...Array.from(active.values(), item => item.display)]
  function follow(record: RecordData): Follow {
    const item: Follow = { ...record, display: { nodeIds: [...(record.affectedIds ?? record.intent.payload.targetNodeIds)], phase: 'pending', ...(record.intent.payload.groupId ? { groupId: record.intent.payload.groupId } : {}) } }
    active.set(record.intent.commandId, item)
    return item
  }
  function restore() {
    if (!api) return
    try {
      for (let i = 0; i < storage.length; i++) {
        const name = storage.key(i)
        if (!name?.startsWith(prefix)) continue
        const record = parseRecord(storage.getItem(name) || '')
        if (name !== key(record.intent.commandId)) throw unavailable()
        const item = follow(record)
        for (const request of item.requests) runtime.tracker.restoreShared(request.requestId, request.nodeId, request.generation)
        if (record.taskId) {
          accepted(item, { taskId: record.taskId, actorUserId: runtime.state().snapshot!.actorUserId,
            commandId: item.intent.commandId, status: 'ACCEPTED', accountId: item.intent.expectedBillingAccountId,
            pricingVersion: item.intent.payload.expectedPricingVersion,
            ...(item.intent.payload.groupId ? { groupId: item.intent.payload.groupId } : {}) }, false)
        }
      }
      for (const intent of api.pending()) {
        if (!isIntent(intent)) throw unavailable()
        if (!active.has(intent.commandId)) {
          if (intent.payload.executeStrategy === 'total') throw unavailable()
          follow({ intent, requests: [], sessionId: '' })
        }
      }
    } catch {
      storageError = true
      runtime.onError(unavailable())
    }
  }
  function check(ids: string[], version: string, own?: Follow, workflow = false, estimate = false) {
    if (storageError) throw unavailable()
    const { snapshot, drafts, leases, ownedLeases, session } = runtime.state()
    if (!snapshot || !canExecute()) throw new CollaborationError('READ_ONLY', '请核对画布生成权限和协同连接')
    if (!ids.length || ids.length > 512 || new Set(ids).size !== ids.length || snapshot.collaborationVersion !== version) throw changed()
    if (Object.keys(drafts).length) throw new CanvasAgentError('EDITOR_BUSY', '请先保存画布草稿')
    const targets = new Set(ids)
    const inputs = snapshot.graph.edges.filter(edge => targets.has(edge.target)).map(edge => edge.source)
    for (const id of new Set([...ids, ...inputs])) {
      const node = snapshot.graph.nodes.find(n => n.id === id)
      if (!node) throw new CollaborationError('NODE_NOT_FOUND', '请核对生成节点和输入')
      if (targets.has(id) && !workflow && !canRunAgentGeneration(node)) throw new CanvasAgentError('UNSUPPORTED_NODE', '此节点不支持普通生成')
      const lease = leases[id]
      if (!estimate && lease && (!session || lease.holderSessionId !== session.sessionId || ownedLeases[id]?.lockEpoch !== lease.lockEpoch))
        throw new CollaborationError('NODE_LOCKED', '其他协作者正在编辑节点')
      if (statusOf(node) === 'running' || [...active.values()].some(record => record !== own && record.display.nodeIds.includes(id)))
        throw new CanvasAgentError('NODE_BUSY', '已有生成任务或待确认的提交，请先核对原任务')
    }
  }
  function accepted(item: Follow, receipt: RunAccepted, persist = true) {
    if (receipt.effectiveNodeIds) {
      const expected = new Set(item.display.nodeIds)
      if (receipt.effectiveNodeIds.length !== expected.size || receipt.effectiveNodeIds.some(id => !expected.has(id))) {
        item.effectiveMismatch = true
        item.affectedIds = [...receipt.effectiveNodeIds]
        item.display = { ...item.display, nodeIds: item.affectedIds }
      }
    }
    if (persist) {
      const { intent, sessionId, requests, affectedIds, effectiveMismatch } = item
      storage.setItem(
        key(intent.commandId),
        JSON.stringify({ intent, sessionId, requests, affectedIds, effectiveMismatch, taskId: receipt.taskId }),
      )
      runtime.balance()
    }
    item.accepted = receipt
    item.display = { ...item.display, phase: 'accepted', taskId: receipt.taskId,
      message: item.effectiveMismatch ? '服务端执行节点与预期不同，请核对原任务' : undefined }
    for (const { requestId } of item.requests)
      runtime.tracker.shared(requestId, item.intent.payload.expectedCanvasVersion, 'submitted', receipt.taskId)
  }
  async function release(item: Follow) {
    const work = item.release
    item.release = undefined
    await work?.()
  }
  async function finish(item: Follow, phase: RunDisplay['phase']) {
    await release(item)
    if (!runtime.connected()) return
    const snapshot = runtime.state().snapshot!
    const task = item.accepted?.taskId
    const nodes = snapshot.graph.nodes
    let incomplete = false
    for (const id of item.display.nodeIds) {
      const node = nodes.find(n => n.id === id)
      const info = taskInfo(node)
      const matched = task && info?.taskId === task
      const status = statusOf(node)
      const success = matched && status === 'success'
      const failed = phase === 'cancelled' || phase === 'failed' ||
        (matched && ['failure', 'failed', 'interrupt', 'interrupted', 'fakeinterrupt', 'skipped', 'blocked'].includes(status))
      const request = item.requests.find(binding => binding.nodeId === id)
      if (!success && !failed) incomplete = true
      if (request) {
        const outcome = success ? 'completed' : failed ? 'failed' : 'monitoring_unknown'
        runtime.tracker.shared(request.requestId, snapshot.collaborationVersion, outcome, task, node,
          phase === 'cancelled' ? '原生成命令已取消' : ['skipped', 'blocked'].includes(status) ? '本节点未执行' : undefined)
      }
    }
    for (const request of item.requests) {
      if (!item.display.nodeIds.includes(request.nodeId))
        runtime.tracker.shared(request.requestId, snapshot.collaborationVersion, 'failed', task, undefined, '服务端未将节点纳入本次任务')
    }
    if (incomplete) {
      item.display = { ...item.display, phase: 'unknown', message: '任务已结束，尚未核对到本次节点回填' }
      return
    }
    storage.removeItem(key(item.intent.commandId))
    active.delete(item.intent.commandId)
    runtime.balance()
    const display = { ...item.display, phase, message: item.effectiveMismatch ? '服务端执行节点与预期不同，请核对原任务' : undefined }
    for (const id of display.nodeIds) {
      completed.delete(id)
      completed.set(id, display)
    }
  }
  async function inspect(item: Follow, current: () => boolean) {
    if (!api || item.sending || !current()) return
    try {
      if (!item.accepted) {
        let result = await api.resolve(item.intent)
        if (!current()) return
        // A late POST may race a missing receipt. Fence only that same command, never interrupt an accepted workflow.
        if (result.status === 'NOT_FOUND') result = await api.resolve(item.intent, true)
        if (!current()) return
        if (result.status === 'CANCELLED') return await finish(item, 'cancelled')
        if (!result.result) throw changed()
        accepted(item, result.result)
      }
      const receipt = item.accepted!
      const task = await api.read(receipt.taskId)
      if (!current()) return
      if (task.accountId !== receipt.accountId || task.actorUserId !== receipt.actorUserId ||
        task.canvasId !== runtime.state().snapshot?.canvasId || task.taskId !== receipt.taskId) throw changed()
      if (runFinished(task)) {
        await runtime.refresh()
        if (current()) await finish(item, phases[task.status])
        return
      }
      if (
        item.display.nodeIds.every(
          id => taskInfo(runtime.state().snapshot?.graph.nodes.find(node => node.id === id))?.taskId === receipt.taskId,
        )
      ) {
        await release(item)
        if (!current()) return
      }
      let phase: RunDisplay['phase'] = 'accepted'
      if (runTerminal(task.status)) phase = 'settling'
      else if (task.status === 'RUNNING') phase = 'running'
      item.display = { ...item.display, phase,
        message: item.effectiveMismatch ? '服务端执行节点与预期不同，请核对原任务' : undefined }
      if (phase !== 'accepted') for (const { requestId } of item.requests)
        runtime.tracker.shared(requestId, runtime.state().snapshot!.collaborationVersion, 'running', task.taskId)
    } catch (error) {
      if (!current()) return
      item.display = { ...item.display, phase: 'unknown', message: '原任务尚未确认，请稍后查询' }
      runtime.onError(error)
    }
  }
  function refresh() {
    if (!runtime.connected() || !active.size) return Promise.resolve()
    if (checking) return checking
    const stamp = epoch
    const current = () => runtime.connected() && stamp === epoch
    checking = Promise.all([...active.values()].map(item => inspect(item, current))).then(() => {
      if (current()) runtime.notify()
    }).finally(() => { checking = undefined })
    return checking
  }
  function invalidate() {
    epoch++
    approvals.clear()
    for (const item of active.values()) item.display = { ...item.display, phase: 'unknown', message: '正在恢复原任务' }
  }
  function pinLease(id: string) {
    const original = runtime.state().ownedLeases[id]
    const token = original?.token
    const epoch = original?.lockEpoch
    return () => {
      const live = runtime.state().ownedLeases[id]
      if (original && (token !== live?.token || epoch !== live.lockEpoch)) throw changed()
    }
  }
  // Match the server's selection expansion while keeping the submitted group ID unchanged.
  function plan(targets: string[], options?: { strategy: 'total'; groupId?: string }) {
    const snapshot = runtime.state().snapshot
    if (!snapshot || !targets.length || targets.length > 512 || new Set(targets).size !== targets.length) throw changed()
    const selected = new Set(targets)
    const nodes = snapshot.graph.nodes
    if (targets.some(id => !nodes.some(node => node.id === id))) throw changed()
    const strategy = options?.strategy ?? 'single'
    const groups = nodes.filter(node => targets.includes(node.id) && node.type === 'group')
    if (groups.some(group => group.showRunButton === false)) throw new CanvasAgentError('UNSUPPORTED_NODE', '该分组不支持执行')
    if (strategy === 'single' && (targets.length !== 1 || groups.length)) throw changed()
    if (targets.length === 1 && groups.length && options?.groupId !== targets[0]) throw changed()
    if (options?.groupId && (targets.length !== 1 || targets[0] !== options.groupId || nodes.find(node => node.id === options.groupId)?.type !== 'group')) throw changed()
    let expanded = true
    while (expanded) {
      expanded = false
      for (const node of nodes) {
        if (typeof node.parentId === 'string' && selected.has(node.parentId) && !selected.has(node.id) &&
          nodes.some(parent => parent.id === node.parentId && parent.type === 'group')) {
          selected.add(node.id)
          expanded = true
        }
      }
    }
    const candidates = nodes.filter((node) => {
      const params = node.data.params
      if (!selected.has(node.id) || !['text', 'image', 'video', 'audio'].includes(node.type) ||
        node.data.type === 'upload' || node.data.type === 'tool' || !params || typeof params !== 'object' || Array.isArray(params)) return false
      const model = params.model
      return model !== null && model !== undefined && model !== false && model !== 0 && model !== '' &&
        (!Array.isArray(model) || model.length > 0) && (typeof model !== 'object' || Array.isArray(model) || Object.keys(model).length > 0)
    }).map(node => node.id)
    if (!candidates.length || candidates.length > 512) throw new CanvasAgentError('UNSUPPORTED_NODE', '没有可执行的生成节点')
    return { ids: candidates, targets: [...targets], strategy, groupId: options?.groupId, lockIds: [...new Set([...nodes.filter(node => selected.has(node.id) && node.type === 'group').map(node => node.id), ...candidates])] } satisfies RunPlan & { ids: string[] }
  }
  function checkLocks(ids: string[]) {
    const { leases, ownedLeases, session } = runtime.state()
    for (const id of ids) {
      const lease = leases[id]
      if (lease && (!session || lease.holderSessionId !== session.sessionId || ownedLeases[id]?.lockEpoch !== lease.lockEpoch))
        throw new CollaborationError('NODE_LOCKED', '其他协作者正在编辑节点')
    }
  }
  async function price(ids: string[], version: string, verify: () => void, runPlan?: RunPlan) {
    const stamp = epoch
    verify()
    check(ids, version, undefined, !!runPlan)
    if (runPlan) checkLocks(runPlan.lockIds)
    const quote = await api!.quote(version, runPlan?.targets ?? ids, runPlan?.strategy ?? 'single')
    verify()
    check(ids, version, undefined, !!runPlan)
    if (runPlan) checkLocks(runPlan.lockIds)
    if (quote.canvas_version !== version || stamp !== epoch) throw changed()
    return quote
  }
  async function dispatch(ids: string[], quote: RunQuote, verify: () => void, sessionId = '', requests: Target[] = [], runPlan?: RunPlan) {
    const version = quote.canvas_version
    const stamp = epoch
    const validate = (item?: Follow) => {
      verify()
      if (epoch !== stamp) throw changed()
      check(ids, version, item, !!runPlan)
      if (runPlan) checkLocks(runPlan.lockIds)
    }
    validate()
    if (quote.can_submit !== true || !quote.pricing_version) throw invalidQuote()
    const session = await runtime.editor()
    validate()
    const intent = await api!.prepare(quote, runPlan?.targets ?? ids, runPlan?.strategy ?? 'single', runPlan?.groupId)
    validate()
    const record = { intent, sessionId, requests, ...(runPlan ? { affectedIds: ids } : {}) }
    const held = await runtime.reserve(runPlan?.lockIds ?? ids, session, validate)
    try {
      validate()
      held.verify()
      try { storage.setItem(key(intent.commandId), JSON.stringify(record)) }
      catch { throw unavailable() }
    } catch (error) {
      await held.release()
      throw error
    }
    const item = follow(record)
    item.release = held.release
    item.sending = true
    runtime.notify()
    let sent = false
    try {
      const result = await api!.send(intent, () => {
        validate(item)
        held.verify()
        if (runtime.state().session !== session) throw changed()
        return session
      }, () => { sent = true })
      if (!result) throw changed()
      if (!runtime.active()) throw changed()
      accepted(item, result)
      return { taskId: result.taskId, version }
    } catch (error) {
      if (!sent) {
        await release(item)
        active.delete(intent.commandId)
        storage.removeItem(key(intent.commandId))
        throw error
      }
      item.display = { ...item.display, phase: 'unknown', message: '提交结果未确认，请查询原任务' }
      runtime.onError(error)
      throw Object.assign(new CollaborationError('SUBMISSION_UNKNOWN', '生成提交结果待确认，请勿再次生成'), { requestPhase: 'sent_unknown' })
    } finally {
      item.sending = false
      runtime.notify()
    }
  }
  function forView(verify: () => void): NonNullable<CollaborationView['generation']> | undefined {
    if (!api) return
    const quotes = new WeakMap<
      RunQuote,
      { ids: string[]; plan: RunPlan; value: RunQuote; stamp: number; view: number; checkLease: () => void }
    >()
    const formalQuotes = new WeakMap<
      RunQuote,
      {
        action: FormalAction
        plan: string
        source: string
        stamp: number
        view: number
        lease: () => void
        value: RunQuote
      }
    >()
    return {
      async quoteFormal(action) {
        const snapshot = runtime.state().snapshot
        const session = runtime.state().session
        const grant = runtime.state().ownedLeases[action.sourceId]
        if (
          !snapshot ||
          !session ||
          !grant ||
          runtime.state().selectedNodeId !== action.sourceId ||
          !runtime.catalog ||
          !runtime.commitFormal ||
          !canExecute()
        )
          throw changed()
        const source = readSharedSeedanceDraft(snapshot.graph.nodes.find(node => node.id === action.sourceId)?.data.seedanceDraft,
          snapshot.graph.nodes.find(node => node.id === action.sourceId)?.data.value)
        if (!source) throw changed()
        const operations = planSeedanceFormal(snapshot, action, runtime.catalog())
        const plan = JSON.stringify(operations)
        const stamp = epoch, view = runtime.viewStamp(), lease = pinLease(action.sourceId)
        const validate = () => {
          verify(); lease()
          if (epoch !== stamp || view !== runtime.viewStamp() || !canExecute() || runtime.state().session !== session ||
            runtime.state().selectedNodeId !== action.sourceId ||
            runtime.state().snapshot?.collaborationVersion !== snapshot.collaborationVersion ||
              JSON.stringify(planSeedanceFormal(runtime.state().snapshot!, action, runtime.catalog!())) !== plan) throw changed()
        }
        validate()
        const quote = await api.quote(snapshot.collaborationVersion, [action.nodeId], 'single', operations)
        validate()
        if (
          quote.canvas_version !== snapshot.collaborationVersion ||
          quote.pricing_version !== null ||
          quote.can_submit !== true
        )
          throw invalidQuote()
        formalQuotes.set(quote, { action: { ...action }, plan, source: JSON.stringify(source), stamp, view, lease, value: { ...quote } })
        return quote
      },
      async submitFormal(action, quote) {
        const saved = formalQuotes.get(quote)
        if (
          !saved ||
          saved.stamp !== epoch ||
          saved.view !== runtime.viewStamp() ||
          JSON.stringify(saved.action) !== JSON.stringify(action) ||
            JSON.stringify(saved.value) !== JSON.stringify(quote) || !runtime.commitFormal || !runtime.catalog) throw changed()
        formalQuotes.delete(quote)
        const original = runtime.state().snapshot
        if (
          !original ||
          original.collaborationVersion !== quote.canvas_version ||
          JSON.stringify(planSeedanceFormal(original, action, runtime.catalog())) !== saved.plan
        )
          throw changed()
        const verifySource = () => {
          verify(); saved.lease()
          const state = runtime.state()
          const source = state.snapshot?.graph.nodes.find(node => node.id === action.sourceId)
          const draft = readSharedSeedanceDraft(source?.data.seedanceDraft, source?.data.value)
          if (saved.stamp !== epoch || saved.view !== runtime.viewStamp() || state.selectedNodeId !== action.sourceId ||
              JSON.stringify(draft) !== saved.source || !draft || draft.expiresAt <= Date.now() || !runtime.catalog ||
              !formalChoices(runtime.catalog(), draft).some(choice => choice.value === action.resolution)) throw changed()
        }
        verifySource()
        const version = await runtime.commitFormal(action, quote.canvas_version, verifySource)
        verifySource()
        const snapshot = runtime.state().snapshot
        const operations = JSON.parse(saved.plan) as ReturnType<typeof planSeedanceFormal>
        const expectedNode = operations.find(op => op.type === 'createNode')
        const node = snapshot?.graph.nodes.find(item => item.id === action.nodeId)
        const edges = snapshot?.graph.edges.filter(item => item.target === action.nodeId) ?? []
        if (!snapshot || snapshot.collaborationVersion !== version || !node || expectedNode?.type !== 'createNode' ||
            canonicalJson(node.data.params) !== canonicalJson(expectedNode.data.params) || edges.length !== 1 ||
            edges[0].id !== action.edgeId || edges[0].source !== action.sourceId) throw changed()
        await runtime.exclusive(async () => {
          const current = await price([action.nodeId], version, verifySource)
          if (
            current.billing_account_id !== quote.billing_account_id ||
            current.discounted_points > quote.discounted_points
          )
            throw changed()
          await dispatch([action.nodeId], current, verifySource)
        })
      },
      async estimate(id) {
        const version = runtime.state().snapshot?.collaborationVersion
        if (!version) throw changed()
        const stamp = epoch, view = runtime.viewStamp()
        const validate = () => {
          verify()
          if (stamp !== epoch || view !== runtime.viewStamp()) throw changed()
          check([id], version, undefined, false, true)
        }
        validate()
        const result = await api.quote(version, [id], 'single')
        validate()
        if (result.canvas_version !== version) throw changed()
        return { ...result }
      },
      async quote(targets, options) {
        const scope = plan(targets, options)
        const view = runtime.viewStamp()
        const leases = scope.lockIds.map(pinLease)
        const checkLease = () => { for (const check of leases) check() }
        const result = await price(scope.ids, runtime.state().snapshot!.collaborationVersion, verify, scope)
        if (runtime.viewStamp() !== view) throw changed()
        checkLease()
        quotes.set(result, { ids: scope.ids, plan: scope, value: { ...result }, stamp: epoch, view, checkLease })
        return result
      },
      async submit(targets, quote) {
        const saved = quotes.get(quote)
        if (!saved || saved.stamp !== epoch || JSON.stringify(saved.plan.targets) !== JSON.stringify(targets)) throw changed()
        quotes.delete(quote)
        await runtime.exclusive(() => dispatch(saved.ids, saved.value, () => {
          verify()
          saved.checkLease()
          if (saved.view !== runtime.viewStamp()) throw changed()
        }, '', [], saved.plan))
      },
      refresh() { verify(); return refresh() },
    }
  }
  const approvalKey = (session: string, request: string) => JSON.stringify([session, request])
  return {
    restore, refresh, invalidate, displays, forView, canExecute,
    hasPending: () => storageError || active.size > 0,
    async quoteAgent(id: string, version: string, session: string, request: string, verify: () => void) {
      if (!session || !/:preflight(?::\d+)?$/.test(request)) throw changed()
      const checkLease = pinLease(id)
      const value = await price([id], version, verify)
      checkLease()
      if (value.can_submit !== true || !value.pricing_version) throw invalidQuote()
      const key = approvalKey(session, request.replace(/:preflight(?=:\d+$|$)/, ':run'))
      if (approvals.size >= MAX_NODE_IDS * 2) approvals.delete(approvals.keys().next().value!)
      approvals.set(key, { id, quote: { ...value }, epoch, checkLease })
      return value
    },
    async submitAgent(targets: Target[], version: string, session: string, verify: () => void) {
      return runtime.exclusive(async () => {
        const ids = targets.map(item => item.nodeId)
        const approved = targets.map(({ nodeId, requestId }) => {
          const key = approvalKey(session, requestId)
          const record = approvals.get(key)
          if (!record || record.id !== nodeId || record.epoch !== epoch || record.quote.canvas_version !== version) throw changed()
          approvals.delete(key)
          return record
        })
        const checkApproval = () => {
          verify()
          for (const record of approved) record.checkLease()
        }
        const quote = await price(ids, version, checkApproval)
        if (approved.some(item => item.quote.billing_account_id !== quote.billing_account_id) ||
          quote.discounted_points > approved.reduce((total, item) => total + item.quote.discounted_points, 0)) throw changed()
        return dispatch(ids, quote, checkApproval, session, targets)
      })
    },
  }
}
