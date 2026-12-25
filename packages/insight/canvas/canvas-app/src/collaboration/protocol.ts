/** Database IDs and revisions are decimal strings throughout this protocol. */
export type Decimal = string
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type JsonObject = { [key: string]: Json }
export type CanvasNode = JsonObject & { id: string; type: string; position: { x: number; y: number }; data: JsonObject }
export type CanvasEdge = JsonObject & { id: string; source: string; target: string }
export type CanvasGraph = JsonObject & {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  virtualNodes?: CanvasNode[]
  virtualEdges?: CanvasEdge[]
}

export interface CanvasSnapshot {
  canvasId: Decimal
  actorUserId: Decimal
  ownerUserId: Decimal
  isOwner: boolean
  name: string
  // Personal writes use the native row version, independently of collaborationVersion.
  versionNumber?: string | number
  thumbnailUrl?: string | null
  templateId?: string | number | null
  taskStatus?: string
  temp?: boolean
  collaborationMode: 'LEGACY' | 'COLLAB'
  collaborationVersion: Decimal
  writeProtocol: 'LEGACY' | 'COLLAB'
  collaborationActive?: boolean
  permissions: { canRead: boolean; canEdit: boolean; canExecute: boolean; canBackup?: boolean }
  graph: CanvasGraph
  nodeRevisions: Record<string, Decimal>
  edgeRevisions: Record<string, Decimal>
}
export interface SessionIdentity {
  sessionId: string
  sessionEpoch: Decimal
  connectionId: string
}
export interface Subscription {
  actorUserId: Decimal
  ticket: string
  ticketExpiresAt: string
  subscriptionId?: string
}
export interface EditingSession extends SessionIdentity, Subscription {
  expiresAt: string
}
export interface PublicLease {
  nodeId: string
  lockEpoch: Decimal
  holderSessionId: string
  holderUserId: Decimal
  holderDisplayName?: string
  holderAvatarUrl?: string | null
  expiresAt: string
}
export interface NodeLease extends Omit<PublicLease, 'holderUserId'> {
  token: string
}

export type EditorImageInput = { edgeId: string; edgeRevision: Decimal; sourceNodeId: string; url: string }

export type EditOperation =
  | {
    type: 'patchNode'
    nodeId: string
    nodeRevision: Decimal
    undoMediaCommandId?: string
    editorImageInputs?: EditorImageInput[]
    localExportReceipt?: string
    patch?: JsonObject
    removePaths?: string[]
  }
  | { type: 'deleteNode'; nodeId: string; nodeRevision: Decimal; expectedEdgeRevisions?: Record<string, Decimal> }
  | {
    type: 'createNode'
    virtual?: boolean
    copyFrom?: { nodeId: string; nodeRevision: Decimal }
    nodeId: string
    nodeType: string
    data: JsonObject
    position: { x: number; y: number }
    extra?: JsonObject
  }
  | {
    type: 'createEdge'
    virtual?: boolean
    edgeId: string
    sourceNodeId: string
    targetNodeId: string
    sourceHandle: string | null
    targetHandle: string | null
    extra?: JsonObject
  }
  | { type: 'deleteEdge'; edgeId: string; edgeRevision: Decimal }
  | { type: 'restoreEdge'; edgeId: string; edgeRevision: Decimal; deleteCommandId: string }
  | { type: 'restoreNode'; nodeId: string; nodeRevision: Decimal; deleteCommandId: string }
  | { type: 'reorderEdges'; targetNodeId: string; edgeIds: string[]; expectedEdgeRevisions: Record<string, Decimal> }
export const MAX_CANVAS_COMMAND_OPERATIONS = 512
export interface CommandPayload {
  baseVersion: Decimal
  releaseAfterCommit: boolean
  lockMode: 'PREHELD' | 'ATOMIC_EPHEMERAL'
  operations: EditOperation[]
  expectedNodeRevisions: Record<string, Decimal>
}
export interface CommandRequest extends CommandPayload, SessionIdentity {
  commandId: string
  lockTokens: Pick<NodeLease, 'nodeId' | 'token' | 'lockEpoch'>[]
}
export interface CommitReceipt {
  commandId: string
  status: 'COMMITTED'
  committedVersion: Decimal
  eventId: string | null
  nodeRevisions: Record<string, Decimal>
  releasedNodeIds: string[]
  operations?: CommittedOperation[]
}
export interface CommandResult {
  commandId: string
  status: 'NOT_FOUND' | 'COMMITTED' | 'CANCELLED'
  committedVersion: Decimal | null
  result: CommitReceipt | null
  resultStatus?: 'RESULT_EXPIRED'
}
export interface ProtocolErrorData {
  code: string
  message?: string
  retryable?: boolean
  details?: Record<string, unknown>
}
export class CollaborationError extends /* plain-error: Standalone Vite protocol, shared with the baseline browser canvas. */ Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {},
    public readonly retryable = false,
  ) {
    super(message)
    this.name = 'CollaborationError'
  }
}
export interface WireEvent {
  type: string
  canvasId: Decimal
  requestId?: string
  code?: string
  payload: Record<string, unknown> | null
  error?: ProtocolErrorData | null
}
export type CommittedOperation =
  | { type: 'upsertNode'; id: string; revision: Decimal; sortOrder: number; virtual?: boolean; value: CanvasNode }
  | { type: 'upsertEdge'; id: string; revision: Decimal; sortOrder: number; virtual?: boolean; value: CanvasEdge }
  | { type: 'deleteNode' | 'deleteEdge'; id: string; revision?: Decimal }
  | { type: 'edgesReordered'; targetNodeId: string; edgeIds: string[]; edgeRevisions: Record<string, Decimal> }
  | { type: 'graphOrderChanged' }
  | { type: 'graphMeta'; value: JsonObject }

export function decimal(value: unknown): Decimal {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(value) || BigInt(value) > 9223372036854775807n) {
    throw new CollaborationError('INVALID_PROTOCOL', '服务返回了无效的编号或版本')
  }
  return value
}
export const newer = (a: Decimal, b: Decimal) => BigInt(decimal(a)) > BigInt(decimal(b))
export const maxVersion = (a: Decimal, b: Decimal) => (newer(a, b) ? a : b)

/** RFC 8785 for JSON values; JS key sorting and number serialization match JCS. */
export function canonicalJson(value: unknown): string {
  if (typeof value === 'string') {
    for (let index = 0; index < value.length; index++) {
      const unit = value.charCodeAt(index)
      if (unit >= 0xd800 && unit <= 0xdbff) {
        const next = value.charCodeAt(++index)
        if (!(next >= 0xdc00 && next <= 0xdfff)) throw new CollaborationError('INVALID_ARGUMENT', '命令含无效的 Unicode 字符')
      } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new CollaborationError('INVALID_ARGUMENT', '命令含无效的 Unicode 字符')
    }
    return JSON.stringify(value)
  }
  if (value === null || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object' && value && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value)
      .sort()
      .map(key => `${canonicalJson(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
      .join(',')}}`
  }
  throw new CollaborationError('INVALID_ARGUMENT', '命令必须为有效的 JSON 数据')
}

export function normalizeCommand(input: Pick<CommandPayload, 'baseVersion' | 'operations'> & Partial<CommandPayload>): CommandPayload {
  decimal(input.baseVersion)
  if (!input.operations.length) throw new CollaborationError('INVALID_ARGUMENT', '画布操作至少需要一项修改')
  return {
    baseVersion: input.baseVersion,
    releaseAfterCommit: input.releaseAfterCommit ?? false,
    lockMode: input.lockMode ?? 'PREHELD',
    operations: input.operations.map((op) => {
      if (op.type === 'patchNode') return { ...op, patch: op.patch ?? {}, removePaths: op.removePaths ?? [] }
      if (op.type === 'createNode' || op.type === 'createEdge') return { ...op, extra: op.extra ?? {} }
      return { ...op }
    }),
    expectedNodeRevisions: { ...input.expectedNodeRevisions },
  }
}

export async function commandHash(canvasId: Decimal, actorUserId: Decimal, payload: CommandPayload): Promise<string> {
  return intentHash(canvasId, actorUserId, 'EDIT', payload)
}

export async function intentHash(canvasId: Decimal, actorUserId: Decimal, kind: 'EDIT' | 'RUN' | 'TOOL_RUN', payload: unknown): Promise<string> {
  const intent = canonicalJson({ canvasId: decimal(canvasId), actorUserId: decimal(actorUserId), kind, payload })
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(intent))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}
