import isEqual from 'lodash-es/isEqual'
import { validCanvasTopology } from '../canvas-topology'
import { CollaborationError, decimal } from './protocol'
import { CanvasToolRuns } from './toolRuns'
import { createGroupRuns, type GroupRuns } from './groupRuns'
import { createMembersApi, readMemberQuota, type MemberQuota } from './members'
import { CanvasCopies } from './copies'
import { CanvasRuns, parseWorkflowTaskResponse, type RunApi } from './runs'
import type { Decimal, JsonObject, SessionIdentity, WireEvent } from './protocol'

type Pending = { resolve: (payload: Record<string, unknown>) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
export interface SocketLike {
  readyState: number
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onerror: ((event: Event) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  send(data: string): void
  close(): void
}

/** Tickets and credentials stay in this instance's memory and never enter URLs in app logs. */
export class CanvasTransport {
  private socket: SocketLike | null = null
  private generation = 0
  private pending = new Map<string, Pending>()
  private identity: SessionIdentity | null = null
  private stopOpening: (() => void) | null = null
  private ready = false
  constructor(
    private readonly canvasId: Decimal,
    private readonly endpoint: string,
    private readonly onEvent: (event: WireEvent) => void,
    private readonly onDisconnect: () => void,
    private readonly socketFactory: (url: string, ticket: string) => SocketLike,
  ) {}

  connect(ticket: string, identity: SessionIdentity | null): Promise<void> {
    this.close()
    this.identity = identity
    const generation = ++this.generation
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.stopOpening = null
        if (error) reject(error)
        else resolve()
      }
      const timer = setTimeout(() => {
        finish(new CollaborationError('TRANSPORT_TIMEOUT', '实时连接超时', {}, true))
        if (generation === this.generation) this.close()
      }, 8000)
      this.stopOpening = () => finish(new CollaborationError('TRANSPORT_CLOSED', '实时连接已关闭', {}, true))
      let socket: SocketLike
      try {
        socket = this.socketFactory(this.endpoint, ticket)
      } catch {
        finish(new CollaborationError('TRANSPORT_UNAVAILABLE', '无法建立实时连接', {}, true))
        return
      }
      this.socket = socket
      socket.onmessage = (message) => {
        if (generation !== this.generation) return
        try {
          if (typeof message.data !== 'string' || message.data.length > 1_048_576) throw new Error()
          const event = JSON.parse(message.data) as WireEvent
          if (event.canvasId !== this.canvasId || typeof event.type !== 'string') throw new Error()
          if (event.type === 'room.ready') {
            if ((event.code && event.code !== 'OK') || !object(event.payload) || typeof event.payload.latestCommittedVersion !== 'string') invalid()
            this.ready = true
            finish()
          }
          const pending = event.requestId && this.pending.get(event.requestId)
          if (pending && event.type.endsWith('.ack')) {
            clearTimeout(pending.timer)
            this.pending.delete(event.requestId!)
            if (event.code === 'OK' && event.payload) pending.resolve(event.payload)
            else pending.reject(new CollaborationError(event.code || 'INVALID_PROTOCOL', event.error?.message || '实时请求失败', event.error?.details, event.error?.retryable))
          }
          this.onEvent(event)
        } catch {
          finish(new CollaborationError('INVALID_PROTOCOL', '实时消息无法读取'))
          this.close()
          this.onDisconnect()
        }
      }
      socket.onerror = () => {
        if (generation !== this.generation) return
        finish(new CollaborationError('TRANSPORT_UNAVAILABLE', '实时连接不可用', {}, true))
        this.close()
        this.onDisconnect()
      }
      socket.onclose = () => {
        if (generation !== this.generation) return
        finish(new CollaborationError('TRANSPORT_CLOSED', '实时连接已断开', {}, true))
        this.close()
        this.onDisconnect()
      }
    })
  }

  isReady() {
    return this.ready && this.socket?.readyState === 1
  }

  rpc(type: string, payload: JsonObject, requestId: string = crypto.randomUUID()): Promise<Record<string, unknown>> {
    if (!this.isReady()) return Promise.reject(new CollaborationError('TRANSPORT_UNAVAILABLE', '正在恢复实时连接', {}, true))
    if (this.pending.has(requestId)) return Promise.reject(new CollaborationError('REQUEST_IN_PROGRESS', '正在等待原请求结果'))
    if (this.pending.size >= 64) return Promise.reject(new CollaborationError('TOO_MANY_REQUESTS', '待确认请求过多，请稍后重试'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new CollaborationError('REQUEST_RESULT_UNKNOWN', '请求结果尚未确认，请以原编号查询或重试', {}, true))
      }, 3000)
      this.pending.set(requestId, { resolve, reject, timer })
      try {
        this.send(type, payload, requestId)
      } catch {
        clearTimeout(timer)
        this.pending.delete(requestId)
        reject(new CollaborationError('REQUEST_RESULT_UNKNOWN', '请求结果尚未确认', {}, true))
      }
    })
  }

  send(type: string, payload: JsonObject, requestId: string = crypto.randomUUID()) {
    if (!this.isReady()) throw new CollaborationError('TRANSPORT_UNAVAILABLE', '实时连接不可用', {}, true)
    this.socket!.send(JSON.stringify({ type, canvasId: this.canvasId, requestId, ...this.identity, payload }))
  }

  close() {
    ++this.generation
    this.ready = false
    this.stopOpening?.()
    this.stopOpening = null
    const previous = this.socket
    this.socket = null
    if (previous) {
      previous.onmessage = previous.onerror = previous.onclose = previous.onopen = null
      previous.close()
    }
    this.pending.forEach((pending) => {
      clearTimeout(pending.timer)
      pending.reject(new CollaborationError('REQUEST_RESULT_UNKNOWN', '连接变化，原请求结果需要确认', {}, true))
    })
    this.pending.clear()
    this.identity = null
  }
}

const gateway = '/desktop-canvas/api/legacy'
type Identity = { userId: string; environment: string }
type CollaborationState = { canvasId: string; collaborationActive: boolean; writeProtocol: 'LEGACY' | 'COLLAB'; personalHandoffReady?: boolean }
type PersonalHandoff = Pick<CollaborationState, 'collaborationActive' | 'writeProtocol'> & { closed: boolean }

export interface CanvasCollaborationApi {
  groupRuns?: GroupRuns
  tools?(storage: Storage): CanvasToolRuns
  editorProject?(
    nodeId: string,
    input?: {
      document: unknown
      mediaRefs: unknown[]
      collaboration: SessionIdentity & { lockEpoch: string; token: string }
    },
  ): Promise<unknown>
  runs?(storage: Storage): RunApi
  members: ReturnType<typeof createMembersApi>
  copies?(storage: Storage): CanvasCopies
  identity(): Identity
  rename?(name: string): Promise<void>
  share?(name: string, canvasData: string, thumbnailUrl: string): Promise<string>
  ensureIdentity(): Promise<void>
  readState(): Promise<CollaborationState>
  read(minVersion?: Decimal): Promise<import('./protocol').CanvasSnapshot>
  createSession(input: { clientId: string; requestId: string; takeover?: boolean; expectedSessionEpoch?: Decimal }): Promise<import('./protocol').EditingSession>
  resume(input: { clientId: string; requestId: string; sessionId: string; sessionEpoch: Decimal }): Promise<import('./protocol').EditingSession>
  subscribe(clientId: string, requestId: string): Promise<import('./protocol').Subscription>
  close(identity: SessionIdentity, requestId: string): Promise<unknown>
  returnToPersonal(identity: SessionIdentity, expectedCanvasVersion: Decimal, requestId: string): Promise<PersonalHandoff>
  presence(cursor?: Decimal): Promise<unknown>
  quota(): Promise<MemberQuota>
  locks(): Promise<{ locks: import('./protocol').PublicLease[] }>
  command(input: import('./protocol').CommandRequest): Promise<import('./protocol').CommitReceipt>
  commandResult(commandId: string): Promise<import('./protocol').CommandResult>
  cancel(commandId: string, requestHash: string): Promise<import('./protocol').CommandResult>
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function invalid(): never { throw new CollaborationError('INVALID_PROTOCOL', '协同服务响应格式无效') }
function identifier(value: unknown): value is string { return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) }
function recordOfDecimals(value: unknown): boolean {
  return object(value) && Object.values(value).every(item => typeof item === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(item))
}
function validNode(value: unknown): boolean {
  return object(value) && typeof value.id === 'string' && typeof value.type === 'string'
    && object(value.data) && object(value.position) && typeof value.position.x === 'number' && Number.isFinite(value.position.x)
    && typeof value.position.y === 'number' && Number.isFinite(value.position.y)
}
function validEdge(value: unknown): boolean {
  return object(value) && typeof value.id === 'string' && typeof value.source === 'string' && typeof value.target === 'string'
}
function snapshot(value: unknown, canvasId: string, actor: string): value is import('./protocol').CanvasSnapshot {
  const permissions = object(value) && object(value.permissions) ? value.permissions : {}
  if (!object(value) || value.canvasId !== canvasId || value.actorUserId !== actor || !identifier(value.ownerUserId)
    || (value.thumbnailUrl != null && typeof value.thumbnailUrl !== 'string')
    || (value.templateId != null && typeof value.templateId !== 'string' && typeof value.templateId !== 'number')
    || (value.taskStatus != null && typeof value.taskStatus !== 'string')
    || typeof value.isOwner !== 'boolean' || typeof value.name !== 'string' || !['LEGACY', 'COLLAB'].includes(String(value.collaborationMode))
    || !['LEGACY', 'COLLAB'].includes(String(value.writeProtocol)) || typeof value.collaborationVersion !== 'string'
    || !/^(0|[1-9][0-9]{0,18})$/.test(value.collaborationVersion) || !object(value.permissions)
    || !['canRead', 'canEdit', 'canExecute'].every(key => typeof permissions[key] === 'boolean')
    || !object(value.graph) || !Array.isArray(value.graph.nodes) || !Array.isArray(value.graph.edges)
    || !value.graph.nodes.every(validNode) || !value.graph.edges.every(validEdge)
    || (value.graph.virtualNodes != null && !Array.isArray(value.graph.virtualNodes))
    || (value.graph.virtualEdges != null && !Array.isArray(value.graph.virtualEdges))
    || (Array.isArray(value.graph.virtualNodes) && !value.graph.virtualNodes.every(validNode))
    || (Array.isArray(value.graph.virtualEdges) && !value.graph.virtualEdges.every(validEdge))
    || !recordOfDecimals(value.nodeRevisions) || !recordOfDecimals(value.edgeRevisions)) return false
  return true
}
function isSubscription(value: unknown): value is import('./protocol').Subscription {
  return object(value) && typeof value.actorUserId === 'string' && typeof value.ticket === 'string' && value.ticket.length > 0
    && typeof value.ticketExpiresAt === 'string'
}
function isSession(value: unknown): value is import('./protocol').EditingSession {
  return isSubscription(value) && 'sessionId' in value && typeof value.sessionId === 'string'
    && 'connectionId' in value && typeof value.connectionId === 'string'
    && 'sessionEpoch' in value && typeof value.sessionEpoch === 'string'
    && 'expiresAt' in value && typeof value.expiresAt === 'string'
}
function isReceipt(value: unknown): value is import('./protocol').CommitReceipt {
  return object(value) && typeof value.commandId === 'string' && value.status === 'COMMITTED'
    && typeof value.committedVersion === 'string' && (value.eventId === null || typeof value.eventId === 'string')
    && recordOfDecimals(value.nodeRevisions) && Array.isArray(value.releasedNodeIds)
    && value.releasedNodeIds.every(id => typeof id === 'string') && (value.operations === undefined || Array.isArray(value.operations))
}
function isCommandResult(value: unknown): value is import('./protocol').CommandResult {
  return object(value) && typeof value.commandId === 'string' && ['NOT_FOUND', 'COMMITTED', 'CANCELLED'].includes(String(value.status))
    && (value.committedVersion === null || typeof value.committedVersion === 'string')
    && (value.result === null || isReceipt(value.result))
}
export function isPublicLease(value: unknown): value is import('./protocol').PublicLease {
  return object(value) && typeof value.nodeId === 'string' && typeof value.lockEpoch === 'string'
    && typeof value.holderSessionId === 'string' && identifier(value.holderUserId) && typeof value.expiresAt === 'string'
    && (value.holderDisplayName == null || typeof value.holderDisplayName === 'string')
}

/**
 * Use the desktop Host for account-bound HTTP requests.
 * @param canvasId - Decimal identifier of the canvas.
 * @returns the collaboration API bound to this canvas.
 */
export function createCanvasApi(canvasId: Decimal): CanvasCollaborationApi {
  if (!identifier(canvasId)) invalid()
  const base = `/game-ai-editor-center/api/v2/canvases/${encodeURIComponent(canvasId)}`
  let account: Identity | null = null
  const identity = (): Identity => account ?? invalid()
  async function ensureIdentity(): Promise<void> {
    let response: Response
    try { response = await fetch(gateway + '/identity', { credentials: 'same-origin', signal: AbortSignal.timeout(15000) }) }
    catch { throw new CollaborationError('TRANSPORT_UNAVAILABLE', '桌面账号不可用', {}, true) }
    if (!response.ok) throw new CollaborationError('AUTH_REQUIRED', '请在桌面客户端重新登录')
    let value: unknown
    try { value = await response.json() } catch { return invalid() }
    if (!object(value) || !identifier(value.userId) || !['test', 'production'].includes(String(value.environment))) invalid()
    if (account && (account.userId !== value.userId || account.environment !== value.environment)) throw new CollaborationError('ACTOR_CHANGED', '登录用户已变化')
    account = { userId: value.userId, environment: String(value.environment) }
  }
  async function call(path: string, input?: object, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'POST', preserveTaskId = false, responseKind?: 'group' | 'project' | 'metadata'): Promise<unknown> {
    const user = identity()
    const query = method === 'GET' && input ? '?' + new URLSearchParams(Object.entries(input).map(([k, v]) => [k, String(v)])).toString() : ''
    let response: Response
    try {
      response = await fetch(gateway + path + query, { method, credentials: 'same-origin', headers: { 'x-canvas-actor': user.userId, 'x-canvas-environment': user.environment,
        ...(method !== 'GET' ? { 'content-type': 'application/json' } : {}) },
      ...(method !== 'GET' ? { body: JSON.stringify(input ?? {}) } : {}), signal: AbortSignal.timeout(15000) })
    } catch { throw new CollaborationError('TRANSPORT_UNAVAILABLE', '协同请求未完成，请核对原操作', {}, true) }
    let envelope: unknown
    try { envelope = preserveTaskId ? parseWorkflowTaskResponse(await response.text()) : await response.json() }
    catch { throw new CollaborationError('INVALID_PROTOCOL', '协同响应无法读取', {}, true) }
    if (!object(envelope)) invalid()
    if ((responseKind === 'project' || responseKind === 'metadata') && response.ok && ['OK', 'SUCCESS', '0', '200'].includes(String(envelope.code))) {
      const data = 'data' in envelope ? envelope.data : envelope.body
      if (object(data) || (method === 'GET' && data === null)) return data
      invalid()
    }
    if (response.ok && (envelope.code === 'OK' || (preserveTaskId && ['SUCCESS', '0', '200'].includes(String(envelope.code))))
      && (object(envelope.data) || (responseKind === 'group' && (envelope.data === true || envelope.data === null)))) return envelope.data
    const details = object(envelope.error) ? envelope.error : {}
    const code = typeof envelope.code === 'string' ? envelope.code : response.status === 401 ? 'AUTH_REQUIRED' : response.status === 403 ? 'FORBIDDEN' : 'INVALID_PROTOCOL'
    throw new CollaborationError(code, typeof envelope.message === 'string' ? envelope.message : typeof envelope.msg === 'string' ? envelope.msg : '协同请求失败', object(details.details) ? details.details : {}, details.retryable === true || response.status >= 500)
  }
  const subscription = (value: unknown): import('./protocol').Subscription => {
    if (!isSubscription(value) || value.actorUserId !== identity().userId) invalid()
    return value
  }
  const session = (value: unknown): import('./protocol').EditingSession => {
    if (!isSession(value) || value.actorUserId !== identity().userId) invalid()
    return value
  }
  return {
    identity, ensureIdentity,
    async rename(name) {
      await call('/game-ai-editor-center/api/canvas/saveOrUpdate', { id: canvasId, name, version: 'comfyui' }, 'POST', false, 'metadata')
    },
    async share(canvasName, canvasData, thumbnailUrl) {
      const result = await call('/game-ai-editor-center/api/canvas/share', { canvasId, canvasName, canvasData, thumbnailUrl }, 'POST', false, 'metadata')
      if (!object(result) || typeof result.code !== 'string' || !result.code.trim()) return invalid()
      return result.code
    },
    runs(storage) { const actor = identity(); return new CanvasRuns(canvasId, actor.userId, actor.environment, storage, call) },
    groupRuns: createGroupRuns((suffix, input) => call(base + suffix, input, input ? 'POST' : 'GET', false, 'group')),
    tools(storage) { const actor = identity(); return new CanvasToolRuns(canvasId, actor.userId, actor.environment, storage, call) },
    async editorProject(nodeId, input) {
      const path = '/game-ai-editor-center/api/editor-project'
      const scope = { canvasId, nodeId }
      let data = input ? await call(path, { ...input, ...scope }, 'PUT', false, 'project')
        : await call(path + '/get', scope, 'GET', false, 'project')
      if (input && object(data) && (!object(data.document) || !Array.isArray(data.mediaRefs))) {
        if ((data.canvasId !== undefined && String(data.canvasId) !== canvasId) ||
            (data.nodeId !== undefined && data.nodeId !== nodeId)) invalid()
        data = await call(path + '/get', scope, 'GET', false, 'project')
        const submitted = JSON.parse(JSON.stringify({ document: input.document, mediaRefs: input.mediaRefs }))
        if (!object(data) || !isEqual({ document: data.document, mediaRefs: data.mediaRefs }, submitted))
          throw new CollaborationError('VERSION_CONFLICT', '云端工程与本次保存不一致，请保留草稿并核对')
      }
      if (data === null && !input) return null
      if (
        !object(data) ||
        String(data.canvasId) !== canvasId ||
        data.nodeId !== nodeId ||
        !object(data.document) ||
        !Array.isArray(data.mediaRefs)
      )
        invalid()
      return { ...data, ...scope }
    },
    members: createMembersApi((suffix, input, method) => call(base + suffix, input, method), () => identity().environment),
    copies(storage) {
      const actor = identity()
      return new CanvasCopies(
        canvasId,
        actor.userId,
        storage,
        (suffix, input, method) => call(base + suffix, input, method),
        actor.environment,
      )
    },
    async readState() {
      await ensureIdentity()
      const result = await call(base, { projection: 'collaboration' }, 'GET')
      if (!object(result) || result.canvasId !== canvasId || typeof result.collaborationActive !== 'boolean'
        || !['LEGACY', 'COLLAB'].includes(String(result.writeProtocol))
        || (result.personalHandoffReady !== undefined && typeof result.personalHandoffReady !== 'boolean')) invalid()
      return result as CollaborationState
    },
    async read(minVersion) {
      await ensureIdentity()
      const result = await call(base, minVersion === undefined ? undefined : { minVersion }, 'GET')
      if (!snapshot(result, canvasId, identity().userId)) invalid()
      const graph = result.graph
      if (graph.virtualNodes === null) delete graph.virtualNodes
      if (graph.virtualEdges === null) delete graph.virtualEdges
      if (!validCanvasTopology([...graph.nodes, ...graph.virtualNodes ?? []], [...graph.edges, ...graph.virtualEdges ?? []])) invalid()
      return result
    },
    async createSession(input) { return session(await call(base + '/sessions', { ...input, clientType: 'BROWSER' })) },
    async resume(input) { return session(await call(base + '/sessions/resume', input)) },
    async subscribe(clientId, requestId) { return subscription(await call(base + '/subscriptions', { clientId, requestId })) },
    close(input, requestId) { return call(base + '/sessions/close', { ...input, requestId }) },
    async returnToPersonal(input, expectedCanvasVersion, requestId) {
      const result = await call(base + '/sessions/return-to-personal', { ...input, expectedCanvasVersion: decimal(expectedCanvasVersion), requestId })
      if (!object(result) || typeof result.closed !== 'boolean' || typeof result.collaborationActive !== 'boolean'
        || !['LEGACY', 'COLLAB'].includes(String(result.writeProtocol))) invalid()
      return result as PersonalHandoff
    },
    presence: cursor => call(base + '/presence', { ...(cursor ? { cursor: decimal(cursor) } : {}), limit: 100 }, 'GET'),
    async quota() {
      const result = await call(base + '/collaborators/' + decimal(identity().userId) + '/quota', undefined, 'GET')
      return readMemberQuota(result)
    },
    async locks() {
      const result = await call(base + '/locks', undefined, 'GET')
      if (!object(result) || !Array.isArray(result.locks) || !result.locks.every(isPublicLease)) invalid()
      return { locks: result.locks }
    },
    async command(input) {
      const result = await call(base + '/commands', input)
      if (!isReceipt(result) || result.commandId !== input.commandId) invalid()
      return result
    },
    async commandResult(id) {
      const result = await call(base + '/commands/' + encodeURIComponent(id), undefined, 'GET')
      if (!isCommandResult(result) || result.commandId !== id) invalid()
      return result
    },
    async cancel(id, requestHash) {
      const result = await call(base + '/commands/' + encodeURIComponent(id) + '/cancel', { requestHash })
      if (!isCommandResult(result) || result.commandId !== id) invalid()
      return result
    },
  }
}

/**
 * Connect through the Host, which pairs the cloud Origin with ticket issuance.
 * @param canvasId - Decimal identifier of the canvas.
 * @param onEvent - Receives scoped collaboration frames.
 * @param onDisconnect - Invoked when the connection closes unexpectedly.
 * @param actorUserId - Desktop account bound to the snapshot.
 * @returns the canvas-bound real-time channel.
 */
export function createChannel(
  canvasId: string, onEvent: (event: WireEvent) => void, onDisconnect: () => void, actorUserId: string,
): CanvasTransport {
  if (!identifier(canvasId) || !identifier(actorUserId)) invalid()
  const globals = globalThis as typeof globalThis & { __DSH_TRANSPORT__?: { streamBaseUrl?: string } }
  const base = globals.__DSH_TRANSPORT__?.streamBaseUrl ?? document.baseURI
  const endpoint = new URL('/desktop-canvas/api/collaboration/socket', base)
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
  return new CanvasTransport(canvasId, endpoint.href, onEvent, onDisconnect, (url, ticket) => {
    const socket = new WebSocket(url)
    socket.addEventListener('open', () => socket.send(JSON.stringify({ canvasId, actorUserId, ticket })), { once: true })
    return socket
  })
}
