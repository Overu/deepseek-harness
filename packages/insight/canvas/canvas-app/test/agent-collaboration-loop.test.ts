// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { getDefaultParamsForModel } from '../src/collaboration/videoProcess/videoProcessModels'
import { nodeOperationsFor } from '@/store/nodeOperations'
import { NativeCollaborationControls } from '../src/collaboration/NativeCollaborationControls'
import { CanvasCopies } from '../src/collaboration/copies'
import { createVideoEditorBridge } from '../src/collaboration/videoEditor/bridge'
import { createVideoDraft } from '../src/collaboration/videoEditor/draft'
import { addSharedNode } from '../src/collaboration/addSharedNode'
import * as binding from '../src/canvas-service-binding'
import { toast } from 'sonner'
import type { DirectorDeskProject } from '../src/collaboration/directorDesk/types'

const legacy = vi.hoisted(() => ({
  graph: vi.fn(), models: vi.fn(), modelPermission: vi.fn(), tools: vi.fn(), update: vi.fn(),
  tone: vi.fn(), prices: vi.fn(), dimensions: vi.fn(), publicTones: vi.fn(), put: vi.fn(),
}))
vi.mock('ali-oss', () => ({ default: class { put = legacy.put } }))
vi.mock('@/services/upload/mediaMetadata', () => ({ getMediaDurationSeconds: async () => undefined }))
vi.mock('@/api/workflow', () => ({
  getFlowData: legacy.graph, getModelParams: legacy.models, listModelNodeSetting: legacy.modelPermission,
  listToolNodeSetting: legacy.tools, updateCanvas: legacy.update, saveFlow: vi.fn(), excuteWorkFlow: vi.fn(),
  fetchTone: legacy.tone, getAllRule: legacy.prices,
}))
vi.mock('@/api/tone', () => ({ fetchPublicToneList: legacy.publicTones, fetchUserTonePage: vi.fn(), fetchToneDetailByVoiceId: vi.fn() }))
vi.mock('@/api/asset', () => ({ getAvailableCapacity: vi.fn() }))
vi.mock('@/components/canvasFlow/utils/mediaDimensionLoader', () => ({ loadIntrinsicMediaDimensions: legacy.dimensions }))
vi.mock('@/utils', () => ({ isSvgImageUrl: () => false, compressImage: vi.fn() }))
vi.mock('@/store/flowStore', () => { throw new Error('Unexpected UI Store import') })
vi.mock('@/routes', () => { throw new Error('Unexpected router import') })

import { CanvasToolRuns } from '../src/collaboration/toolRuns'
import { CanvasRuns } from '../src/collaboration/runs'
import { createCanvasContext } from '../src/canvas-context'
import { createCanvasAgentAdapter } from '../src/agent-adapter'
import { createCanvasServiceRuntime } from '../src/canvas-service'
import { registerCanvasTools } from '../../src/host/canvas-tools'
import { registerCanvasGraphTools } from '../../src/host/canvas-graph-tools'
import { CollaborationError, commandHash, normalizeCommand } from '../src/collaboration/protocol'
import type {
  CanvasEdge,
  CanvasNode,
  CanvasSnapshot,
  CommandRequest,
  CommitReceipt,
  CommittedOperation,
  EditingSession,
  JsonObject,
  NodeLease,
  PublicLease,
  SessionIdentity,
  WireEvent,
} from '../src/collaboration/protocol'

const canvasId = '9007199254740993'
const nodeId = 'text-1'
const expiresAt = '2099-01-01T00:00:00.000Z'
const copy = <T>(value: T): T => structuredClone(value)

/**
 * An in-memory replacement for the remote HTTP and WebSocket services.
 * It models separate users, the same canvas version, node revisions, leases and command receipts.
 */
function createServer(readOnlyActors: string[] = [], personal = false) {
  let canvasName = '双端测试'
  const rename = vi.fn(async (name: string) => { canvasName = name })
  const share = vi.fn(async (_name: string, _data: string, _thumbnail: string) => 'share-code')
  let version = 8
  let allowExecution = false
  let revision = 5
  let otherRevision = 1
  let virtualRevision = 1
  const extraNodeRevisions: Record<string, string> = {}
  const edgeRevisions: Record<string, string> = { 'virtual-edge-1': '1' }
  let lockEpoch = 0
  let probes = 0
  const renewals: string[] = []
  const activity: boolean[] = []
  let interruptLocks = false
  let committed = 0
  let dropNextCommandReply = false
  let dropNextCommandBeforeAcceptance = false
  let staleNextCommandResult = false
  let collaborative = !personal
  let invitationReads = 0
  let invitationWrites = 0
  let delayedCommand: CommandRequest | undefined
  let lastWriteRequest: CommandRequest | undefined
  const cancellations: Array<{ commandId: string; requestHash: string }> = []
  const cancelled = new Set<string>()
  const graph: CanvasSnapshot['graph'] = {
    nodes: [
      { id: nodeId, type: 'text', position: { x: 0, y: 0 }, data: { title: '文本', value: '初始内容', params: {}, extra: 'keep' } },
      { id: 'other', type: 'text', position: { x: 100, y: 0 }, data: { title: '另一节点', value: '原值', params: {} } },
    ],
    edges: [],
    virtualNodes: [{ id: 'virtual-1', type: 'text', selected: true, position: { x: 200, y: 0 }, data: { title: '虚拟', value: '保留' } }],
    virtualEdges: [{ id: 'virtual-edge-1', selected: true, source: nodeId, target: 'virtual-1', sourceHandle: null, targetHandle: null }],
  }
  const sessions = new Map<string, EditingSession>()
  const leases = new Map<string, NodeLease & { holderUserId: string }>()
  const receipts = new Map<string, CommitReceipt>()
  const deletedNodes = new Map<string, { node: CanvasNode; revision: string; virtual: boolean; commandId: string; actor: string }>()
  const deletedEdges = new Map<string, { edge: CanvasEdge; revision: string; virtual: boolean; commandId: string; actor: string }>()
  const channels = new Set<{
    actor: string
    ready: boolean
    onEvent: (event: WireEvent) => void
    onDisconnect: () => void
  }>()
  let nextLockedTarget: string | undefined
  const publicLocks = (): PublicLease[] => [...leases.values()].map(({ token: _token, ...lease }) => copy(lease))
  const snapshot = (actor: string): CanvasSnapshot => ({
    canvasId, actorUserId: actor, ownerUserId: '1', isOwner: actor === '1',
    name: canvasName, versionNumber: version + 10, taskStatus: 'SUCCESS', collaborationMode: 'COLLAB', collaborationVersion: String(version),
    writeProtocol: collaborative || sessions.size ? 'COLLAB' : 'LEGACY', collaborationActive: collaborative,
    permissions: { canRead: true, canEdit: !readOnlyActors.includes(actor), canExecute: allowExecution, canBackup: false },
    graph: copy(graph), nodeRevisions: {
      ...(graph.nodes.some(node => node.id === nodeId) && { [nodeId]: String(revision) }),
      ...(graph.nodes.some(node => node.id === 'other') && { other: String(otherRevision) }),
      ...(graph.virtualNodes?.some(node => node.id === 'virtual-1') && { 'virtual-1': String(virtualRevision) }),
      ...extraNodeRevisions,
    },
    edgeRevisions: copy(edgeRevisions),
  })
  const emit = (event: WireEvent) => {
    for (const channel of channels) if (channel.ready) channel.onEvent(copy(event))
  }
  const identity = (actor: string) => {
    const session = sessions.get(actor)
    if (!session) throw new CollaborationError('SESSION_EXPIRED', '会话已过期')
    return session
  }
  const checkIdentity = (actor: string, incoming: SessionIdentity) => {
    const session = identity(actor)
    if (
      incoming.sessionId !== session.sessionId ||
      incoming.sessionEpoch !== session.sessionEpoch ||
      incoming.connectionId !== session.connectionId
    ) {
      throw new CollaborationError('SESSION_REPLACED', '编辑会话已变化')
    }
  }
  const releaseActor = (actor: string) => {
    for (const [id, lease] of leases) if (lease.holderUserId === actor) leases.delete(id)
  }
  const grant = (actor: string): EditingSession => ({
    actorUserId: actor, ticket: `ticket-${actor}`, ticketExpiresAt: expiresAt,
    sessionId: `session-${actor}`, sessionEpoch: '1', connectionId: `connection-${actor}-${crypto.randomUUID()}`, expiresAt,
  })
  const editorProject = vi.fn(async (_node: string, input?: object) => input ?? null)
  const connector = (actor: string) => ({
    createCanvasApi(id: string) {
      expect(id).toBe(canvasId)
      return {
        editorProject, rename, share,
        tools: (storage: Storage) => new CanvasToolRuns(canvasId, actor, 'test', storage, async () => {
          throw new Error('Unexpected external task request')
        }),
        identity: () => ({ userId: actor, environment: 'test' as const }),
        ensureIdentity: async () => {},
        presence: async () => ({
          status: 'AVAILABLE', userCount: 2, nextCursor: null,
          items: ['1', '2'].map(userId => ({ userId, connectionCount: 1, displayName: '成员' + userId })),
        }),
        quota: async () => ({ quotaMode: 'LIFETIME' as const, limitPoints: 0, remainingPoints: 0, ownerPointsExhausted: false }),
        readState: async () => ({ canvasId, collaborationActive: collaborative, writeProtocol: collaborative || sessions.size ? 'COLLAB' as const : 'LEGACY' as const,
          ...(!collaborative && sessions.size > 0 && { personalHandoffReady: sessions.size === 1 && sessions.has(actor) }) }),
        returnToPersonal: async (session: SessionIdentity, expectedVersion: string, _requestId: string) => {
          checkIdentity(actor, session)
          if (actor !== '1' || collaborative || sessions.size !== 1 || String(version) !== expectedVersion)
            return { closed: false, collaborationActive: collaborative, writeProtocol: 'COLLAB' as const }
          sessions.delete(actor)
          return { closed: true, collaborationActive: false, writeProtocol: 'LEGACY' as const }
        },
        members: {
          currentInvitation: async () => {
            invitationReads++
            return { invitationId: '42', inviteUrl: 'https://www-test.dynsight.net/canvas-invite#token=example', expiresAt, permission: 'EDITOR' as const, canExecute: false, canBackup: false, quotaMode: 'UNLIMITED' as const, limitPoints: null }
          },
          invite: async () => {
            invitationWrites++
            return { invitationId: '42', inviteUrl: 'https://www-test.dynsight.net/canvas-invite#token=example', expiresAt, permission: 'EDITOR' as const, canExecute: false, canBackup: false, quotaMode: 'UNLIMITED' as const, limitPoints: null }
          },
          list: async () => ({ items: collaborative ? [{ userId: '2', invitationId: '42', permission: 'EDITOR' as const, canExecute: false, quotaReady: true, status: 'ACTIVE' as const }] : [], nextCursor: null }),
          usage: async (subject?: string) => ({ canvas_id: canvasId, subject_user_id: subject ?? null, items: [], next_cursor: null }),
        },
        read: async (minimum?: string) => {
          if (minimum && BigInt(minimum) > BigInt(version)) throw new CollaborationError('VERSION_NOT_READY', '等待版本', {}, true)
          return snapshot(actor)
        },
        subscribe: async () => ({ actorUserId: actor, ticket: `ticket-${actor}`, ticketExpiresAt: expiresAt, subscriptionId: `sub-${actor}` }),
        createSession: async () => {
          if (readOnlyActors.includes(actor)) throw new CollaborationError('FORBIDDEN', '没有编辑权限')
          if (sessions.has(actor)) throw new CollaborationError('TAKEOVER_REQUIRED', '会话正在使用', { currentSessionEpoch: '1' })
          const session = grant(actor); sessions.set(actor, session); return copy(session)
        },
        resume: async (input: { sessionId: string; sessionEpoch: string }) => {
          const previous = identity(actor)
          if (previous.sessionId !== input.sessionId || previous.sessionEpoch !== input.sessionEpoch) throw new CollaborationError('SESSION_REPLACED', '会话已变化')
          releaseActor(actor)
          const session = { ...previous, connectionId: `connection-${actor}-${crypto.randomUUID()}` }
          sessions.set(actor, session); return copy(session)
        },
        close: async () => { releaseActor(actor); sessions.delete(actor) },
        locks: async () => {
          if (interruptLocks) {
            interruptLocks = false
            for (const channel of channels) if (channel.actor === actor && channel.ready) channel.onDisconnect()
          }
          return { locks: publicLocks() }
        },
        command: async (request: CommandRequest) => {
          if (readOnlyActors.includes(actor)) throw new CollaborationError('FORBIDDEN', '没有编辑权限')
          lastWriteRequest = copy(request)
          if (cancelled.has(request.commandId)) throw new CollaborationError('COMMAND_CANCELLED', '命令已取消')
          if (dropNextCommandBeforeAcceptance) {
            dropNextCommandBeforeAcceptance = false
            delayedCommand = copy(request)
            for (const channel of channels) if (channel.actor === actor && channel.ready) {
              channel.ready = false; channel.onDisconnect()
            }
            throw new CollaborationError('TRANSPORT_UNAVAILABLE', '请求未送达', {}, true)
          }
          const previous = receipts.get(request.commandId)
          if (previous) return copy(previous)
          checkIdentity(actor, request)
          if (BigInt(request.baseVersion) > BigInt(version)) throw new CollaborationError('VERSION_CONFLICT', '版本超前')
          const single = request.operations[0]
          const textOnly = request.operations.length === 1 && single?.type === 'patchNode' &&
            (single.nodeId === nodeId || single.nodeId === 'other') && Object.keys(single.patch ?? {}).every(key => key === 'data')
          if (!textOnly) {
            const next = copy(graph)
            const nodeRevisions = copy(snapshot(actor).nodeRevisions)
            const nextEdgeRevisions = copy(edgeRevisions)
            const nextDeletedNodes = new Map(deletedNodes)
            const nextDeletedEdges = new Map(deletedEdges)
            const events: CommittedOperation[] = []
            const changed: Record<string, string> = {}
            const allNodes = () => [...next.nodes, ...next.virtualNodes ?? []]
            const allEdges = () => [...next.edges, ...next.virtualEdges ?? []]
            const merge = (target: JsonObject, patch: JsonObject) => {
              for (const [key, value] of Object.entries(patch)) {
                const old = target[key]
                if (value && typeof value === 'object' && !Array.isArray(value) && old && typeof old === 'object' && !Array.isArray(old)) merge(old, value)
                else target[key] = copy(value)
              }
            }
            const requireNode = (id: string, expected?: string, requireLease = true) => {
              const node = allNodes().find(item => item.id === id)
              if (!node) throw new CollaborationError('NODE_NOT_FOUND', '节点不存在')
              if (expected !== undefined && nodeRevisions[id] !== expected) throw new CollaborationError('NODE_VERSION_CONFLICT', '节点版本已变化')
              const lease = leases.get(id)
              const token = request.lockTokens.find(item => item.nodeId === id)
              if (requireLease && lease && (lease.holderUserId !== actor || lease.holderSessionId !== request.sessionId ||
                token?.token !== lease.token || token.lockEpoch !== lease.lockEpoch)) throw new CollaborationError('NODE_LOCKED', '节点正在编辑')
              if (request.lockMode === 'PREHELD' && (!lease || lease.holderUserId !== actor || token?.token !== lease.token || token.lockEpoch !== lease.lockEpoch))
                throw new CollaborationError('LOCK_NOT_OWNED', '需要有效的节点锁')
              return node
            }
            for (const [id, expected] of Object.entries(request.expectedNodeRevisions)) requireNode(id, expected)
            for (const op of request.operations) {
              if (op.type === 'patchNode') {
                const node = requireNode(op.nodeId, op.nodeRevision)
                if (!Object.keys(op.patch ?? {}).length && !op.removePaths?.length) continue
                merge(node, op.patch ?? {})
                for (const path of op.removePaths ?? []) {
                  const fields = path.slice(1).split('/').map(field => field.replace(/~1/g, '/').replace(/~0/g, '~'))
                  let parent: JsonObject = node
                  for (const field of fields.slice(0, -1)) {
                    const next = parent[field]
                    if (!next || typeof next !== 'object' || Array.isArray(next)) throw new CollaborationError('INVALID_ARGUMENT', '路径无效')
                    parent = next
                  }
                  delete parent[fields.at(-1)!]
                }
                const nextRevision = String(Number(nodeRevisions[node.id]) + 1)
                nodeRevisions[node.id] = nextRevision; changed[node.id] = nextRevision
                events.push({ type: 'upsertNode', id: node.id, revision: nextRevision, sortOrder: 0, virtual: next.virtualNodes?.some(item => item.id === node.id), value: copy(node) })
              } else if (op.type === 'createNode') {
                if (allNodes().some(node => node.id === op.nodeId)) throw new CollaborationError('NODE_ALREADY_EXISTS', '节点已存在')
                if (op.copyFrom) requireNode(op.copyFrom.nodeId, op.copyFrom.nodeRevision, false)
                const node = {
                  ...copy(op.extra ?? {}),
                  id: op.nodeId,
                  type: op.nodeType,
                  position: copy(op.position),
                  data: copy(op.data),
                };
                (op.virtual ? (next.virtualNodes ??= []) : next.nodes).push(node)
                nodeRevisions[node.id] = '1'; changed[node.id] = '1'
                events.push({ type: 'upsertNode', id: node.id, revision: '1', sortOrder: 0, virtual: op.virtual, value: copy(node) })
              } else if (op.type === 'deleteNode') {
                const old = requireNode(op.nodeId, op.nodeRevision)
                const tombstone = String(BigInt(nodeRevisions[op.nodeId]) + 1n)
                nextDeletedNodes.set(op.nodeId, {
                  node: copy(old),
                  revision: tombstone,
                  virtual: !!next.virtualNodes?.some(n => n.id === op.nodeId),
                  commandId: request.commandId,
                  actor,
                })
                next.nodes = next.nodes.filter(node => node.id !== op.nodeId)
                if (next.virtualNodes) next.virtualNodes = next.virtualNodes.filter(node => node.id !== op.nodeId)
                for (const edge of allEdges().filter(item => item.source === op.nodeId || item.target === op.nodeId)) {
                  const edgeRevision = String(BigInt(nextEdgeRevisions[edge.id]) + 1n)
                  nextDeletedEdges.set(edge.id, {
                    edge: copy(edge),
                    revision: edgeRevision,
                    virtual: !!next.virtualEdges?.some(e => e.id === edge.id),
                    commandId: request.commandId,
                    actor,
                  })
                  next.edges = next.edges.filter(item => item.id !== edge.id)
                  if (next.virtualEdges) next.virtualEdges = next.virtualEdges.filter(item => item.id !== edge.id)
                  delete nextEdgeRevisions[edge.id]; events.push({ type: 'deleteEdge', id: edge.id, revision: edgeRevision })
                }
                delete nodeRevisions[op.nodeId]; events.push({ type: 'deleteNode', id: op.nodeId, revision: tombstone })
              } else if (op.type === 'createEdge') {
                if (![op.sourceNodeId, op.targetNodeId].every(id => allNodes().some(node => node.id === id))) throw new CollaborationError('NODE_NOT_FOUND', '端点不存在')
                if (allEdges().some(edge => edge.id === op.edgeId)) throw new CollaborationError('EDGE_ALREADY_EXISTS', '连线已存在')
                const edge = {
                  ...copy(op.extra ?? {}),
                  id: op.edgeId,
                  source: op.sourceNodeId,
                  target: op.targetNodeId,
                  sourceHandle: op.sourceHandle,
                  targetHandle: op.targetHandle,
                };
                (op.virtual ? (next.virtualEdges ??= []) : next.edges).push(edge)
                nextEdgeRevisions[edge.id] = '1'
                events.push({ type: 'upsertEdge', id: edge.id, revision: '1', sortOrder: 0, virtual: op.virtual, value: copy(edge) })
              } else if (op.type === 'deleteEdge') {
                const edge = allEdges().find(item => item.id === op.edgeId)
                if (!edge || nextEdgeRevisions[edge.id] !== op.edgeRevision) throw new CollaborationError('EDGE_VERSION_CONFLICT', '连线已变化')
                const edgeRevision = String(BigInt(nextEdgeRevisions[edge.id]) + 1n)
                nextDeletedEdges.set(edge.id, {
                  edge: copy(edge),
                  revision: edgeRevision,
                  virtual: !!next.virtualEdges?.some(e => e.id === edge.id),
                  commandId: request.commandId,
                  actor,
                })
                next.edges = next.edges.filter(item => item.id !== edge.id)
                if (next.virtualEdges) next.virtualEdges = next.virtualEdges.filter(item => item.id !== edge.id)
                delete nextEdgeRevisions[edge.id]; events.push({ type: 'deleteEdge', id: edge.id, revision: edgeRevision })
              } else if (op.type === 'restoreNode') {
                const original = nextDeletedNodes.get(op.nodeId)
                if (!original || original.actor !== actor || original.commandId !== op.deleteCommandId || original.revision !== op.nodeRevision || allNodes().some(n => n.id === op.nodeId)) throw new CollaborationError('UNDO_CONFLICT', '原删除记录已变化')
                const restored = copy(original.node), nextRevision = String(BigInt(original.revision) + 1n);
                (original.virtual ? (next.virtualNodes ??= []) : next.nodes).push(restored)
                nodeRevisions[op.nodeId] = nextRevision; changed[op.nodeId] = nextRevision
                nextDeletedNodes.delete(op.nodeId)
                events.push({ type: 'upsertNode', id: op.nodeId, revision: nextRevision, sortOrder: 0, virtual: original.virtual, value: restored })
              } else if (op.type === 'restoreEdge') {
                const original = nextDeletedEdges.get(op.edgeId)
                if (!original || original.actor !== actor || original.commandId !== op.deleteCommandId || original.revision !== op.edgeRevision || allEdges().some(e => e.id === op.edgeId)) throw new CollaborationError('UNDO_CONFLICT', '原删除记录已变化')
                if (![original.edge.source, original.edge.target].every(id => allNodes().some(n => n.id === id))) throw new CollaborationError('NODE_NOT_FOUND', '端点不存在')
                const restored = copy(original.edge), nextRevision = String(BigInt(original.revision) + 1n);
                (original.virtual ? (next.virtualEdges ??= []) : next.edges).push(restored)
                nextEdgeRevisions[op.edgeId] = nextRevision; nextDeletedEdges.delete(op.edgeId)
                events.push({ type: 'upsertEdge', id: op.edgeId, revision: nextRevision, sortOrder: 0, virtual: original.virtual, value: restored })
              } else throw new CollaborationError('INVALID_ARGUMENT', '测试未实现此操作')
            }
            if (request.operations.some(op => op.type === 'restoreNode' || op.type === 'restoreEdge')) events.push({ type: 'graphOrderChanged' })
            graph.nodes = next.nodes
            graph.edges = next.edges
            graph.virtualNodes = next.virtualNodes
            graph.virtualEdges = next.virtualEdges
            deletedNodes.clear(); nextDeletedNodes.forEach((value, key) => deletedNodes.set(key, value))
            deletedEdges.clear(); nextDeletedEdges.forEach((value, key) => deletedEdges.set(key, value))
            revision = Number(nodeRevisions[nodeId] ?? 0); otherRevision = Number(nodeRevisions.other ?? 0)
            virtualRevision = Number(nodeRevisions['virtual-1'] ?? 0)
            for (const id of Object.keys(extraNodeRevisions)) delete extraNodeRevisions[id]
            for (const [id, value] of Object.entries(nodeRevisions)) if (id !== nodeId && id !== 'other' && id !== 'virtual-1') extraNodeRevisions[id] = value
            for (const id of Object.keys(edgeRevisions)) delete edgeRevisions[id]
            Object.assign(edgeRevisions, nextEdgeRevisions)
            version++; committed++
            const releasedNodeIds = request.operations.flatMap(op => op.type === 'deleteNode' && leases.has(op.nodeId) ? [op.nodeId] : [])
            for (const id of releasedNodeIds) leases.delete(id)
            const receipt: CommitReceipt = { commandId: request.commandId, status: 'COMMITTED', committedVersion: String(version), eventId: `event-${version}`, nodeRevisions: changed, releasedNodeIds, operations: events }
            receipts.set(request.commandId, receipt)
            emit({ type: 'canvas.committed', canvasId, payload: { committedVersion: String(version), commandId: request.commandId, operations: events } })
            if (dropNextCommandReply) { dropNextCommandReply = false; throw new CollaborationError('TRANSPORT_UNAVAILABLE', '回执丢失', {}, true) }
            return copy(receipt)
          }
          if (request.operations.length !== 1 || request.operations[0].type !== 'patchNode') throw new CollaborationError('INVALID_ARGUMENT', '测试仅支持一个文本修改')
          const op = request.operations[0]
          const node = graph.nodes.find(item => item.id === op.nodeId)
          const currentRevision = op.nodeId === nodeId ? revision : otherRevision
          if (!node || op.nodeRevision !== String(currentRevision)) throw new CollaborationError('NODE_VERSION_CONFLICT', '节点版本已变化')
          const active = leases.get(op.nodeId)
          const supplied = request.lockTokens.find(item => item.nodeId === op.nodeId)
          if (active && (active.holderUserId !== actor || supplied?.token !== active.token || supplied.lockEpoch !== active.lockEpoch)) {
            throw new CollaborationError('NODE_LOCKED', '节点正在编辑')
          }
          if (!active && request.lockMode !== 'ATOMIC_EPHEMERAL') throw new CollaborationError('LOCK_NOT_OWNED', '需要锁')
          const data = op.patch?.data
          if (!data || typeof data !== 'object' || Array.isArray(data)) throw new CollaborationError('INVALID_ARGUMENT', '缺少节点数据')
          Object.assign(node.data, copy(data))
          if (op.nodeId === nodeId) revision++; else otherRevision++
          const nextRevision = op.nodeId === nodeId ? revision : otherRevision
          version++; committed++
          const operations = [{ type: 'upsertNode' as const, id: op.nodeId, revision: String(nextRevision), sortOrder: 0, value: copy(node) }]
          const receipt: CommitReceipt = { commandId: request.commandId, status: 'COMMITTED', committedVersion: String(version), eventId: `event-${version}`, nodeRevisions: { [op.nodeId]: String(nextRevision) }, releasedNodeIds: [], operations }
          receipts.set(request.commandId, receipt)
          emit({ type: 'canvas.committed', canvasId, payload: { committedVersion: String(version), commandId: request.commandId, operations } })
          if (dropNextCommandReply) { dropNextCommandReply = false; throw new CollaborationError('TRANSPORT_UNAVAILABLE', '回执丢失', {}, true) }
          return copy(receipt)
        },
        commandResult: async (commandId: string) => {
          if (staleNextCommandResult) {
            staleNextCommandResult = false
            return { commandId, status: 'NOT_FOUND' as const, committedVersion: null, result: null }
          }
          const result = receipts.get(commandId)
          if (cancelled.has(commandId)) return { commandId, status: 'CANCELLED' as const, committedVersion: null, result: null }
          return { commandId, status: result ? 'COMMITTED' as const : 'NOT_FOUND' as const, committedVersion: result?.committedVersion ?? null, result: result ? copy(result) : null }
        },
        cancel: async (commandId: string, requestHash: string) => {
          expect(requestHash).toMatch(/^[a-f0-9]{64}$/)
          expect(lastWriteRequest?.commandId).toBe(commandId)
          expect(requestHash).toBe(await commandHash(canvasId, actor, normalizeCommand(lastWriteRequest!)))
          cancellations.push({ commandId, requestHash })
          const result = receipts.get(commandId)
          if (result) return { commandId, status: 'COMMITTED' as const, committedVersion: result.committedVersion, result: copy(result) }
          cancelled.add(commandId)
          return { commandId, status: 'CANCELLED' as const, committedVersion: null, result: null }
        },
      }
    },
    createChannel(id: string, onEvent: (event: WireEvent) => void, onDisconnect: () => void, boundActor: string) {
      expect(id).toBe(canvasId); expect(boundActor).toBe(actor)
      const channel = { actor, ready: false, onEvent, onDisconnect }
      channels.add(channel)
      return {
        isReady: () => channel.ready,
        connect: async (_ticket: string, _identity: SessionIdentity | null) => {
          channel.ready = true
          onEvent({ type: 'room.ready', canvasId, code: 'OK', payload: { latestCommittedVersion: String(version), locks: publicLocks() } })
        },
        close: () => { channel.ready = false },
        rpc: async (type: string, input: JsonObject) => {
          if (!channel.ready) throw new CollaborationError('TRANSPORT_UNAVAILABLE', '连接已断开', {}, true)
          if (type === 'heartbeat') {
            probes++
            const payload = { latestCommittedVersion: String(version), locks: publicLocks(), sessionValid: sessions.has(actor) }
            onEvent({ type: 'heartbeat.ack', canvasId, code: 'OK', payload })
            return payload
          }
          if (type === 'lock.acquire') {
            const id = String(input.nodeId)
            if (nextLockedTarget === id) {
              nextLockedTarget = undefined
              throw new CollaborationError('NODE_LOCKED', '其他用户已取得锁')
            }
            if (leases.has(id)) throw new CollaborationError('NODE_LOCKED', '节点正在编辑')
            const session = identity(actor)
            const lease = { nodeId: id, token: `lock-${++lockEpoch}`, lockEpoch: String(lockEpoch), holderSessionId: session.sessionId, holderUserId: actor, expiresAt }
            leases.set(id, lease)
            emit({ type: 'node_locked', canvasId, payload: { nodeId: id } })
            const { holderUserId: _holder, ...owned } = lease
            return copy(owned)
          }
          if (type === 'lock.renew') {
            renewals.push(String(input.lockEpoch))
            activity.push(input.editActivity === true)
            const lease = leases.get(String(input.nodeId))
            if (!lease || lease.holderUserId !== actor || lease.token !== input.token || lease.lockEpoch !== input.lockEpoch) throw new CollaborationError('LOCK_EXPIRED', '锁已过期')
            return { expiresAt }
          }
          if (type === 'lock.release') {
            const lease = leases.get(String(input.nodeId))
            if (!lease || lease.holderUserId !== actor || lease.token !== input.token || lease.lockEpoch !== input.lockEpoch) throw new CollaborationError('LOCK_EXPIRED', '锁已过期')
            leases.delete(lease.nodeId)
            emit({ type: 'node_unlocked', canvasId, payload: { nodeId: lease.nodeId } })
            return {}
          }
          throw new CollaborationError('INVALID_ARGUMENT', `未知请求 ${type}`)
        },
      }
    },
  })
  return {
    connector, snapshot, editorProject, committed: () => committed,
    removeNodeExtension() { delete graph.nodes[0].data.extra },
    seedImage() {
      const product = ['a', 'b'].map(key => ({ value: 'https://example.test/' + key + '.png', key }))
      graph.nodes.push({ id: 'media', type: 'image', position: { x: 0, y: 0 }, data: { title: '图片', product, value: product[0].value, params: {} } })
      extraNodeRevisions.media = '1'
    },
    rename, share,
    seedVideoDraft() {
      graph.nodes.push({ id: 'draft', type: 'video', position: { x: 0, y: 500 }, data: { title: '视频', value: 'https://example.test/draft.mp4',
        seedanceDraft: { resultUrl: 'https://example.test/draft.mp4', expiresAt: 4102444800000, model: 'formal', inputMode: 'text_to_video' } } })
      extraNodeRevisions.draft = '1'
    },
    refuseNextAcquire(id: string) { nextLockedTarget = id },
    permitGeneration(value = true) {
      allowExecution = value
      for (const node of graph.nodes) node.data.params = { prompt: '测试', model: 'fixture' }
    },
    result(taskId: string, status: string, value: string) {
      const node = graph.nodes[0]
      node.data = { ...node.data, taskInfo: { taskId, status }, value }
      const change: CommittedOperation = { type: 'upsertNode', id: node.id, revision: String(++revision), sortOrder: 0, value: node }
      emit({ type: 'canvas.committed', canvasId, payload: { committedVersion: String(++version), operations: [change] } })
    },
    resultFor(id: string, taskId: string, value: string) {
      const node = graph.nodes.find(item => item.id === id)
      if (!node) throw new Error('生成节点不存在')
      node.data = { ...node.data, taskInfo: { taskId, status: 'success' }, value, product: [{ value }] }
      const next = String(BigInt(extraNodeRevisions[id]) + 1n)
      extraNodeRevisions[id] = next
      const change: CommittedOperation = { type: 'upsertNode', id, revision: next, sortOrder: 0, value: copy(node) }
      emit({ type: 'canvas.committed', canvasId, payload: { committedVersion: String(++version), operations: [change] } })
    },
    lockOwner(id: string) { return leases.get(id)?.holderUserId },
    probes: () => probes, renewals, activity,
    interruptNextLockRead() { interruptLocks = true },
    pulse(sessionValid = true) {
      emit({ type: 'heartbeat.ack', canvasId, code: 'OK', payload: { latestCommittedVersion: String(version), locks: publicLocks(), sessionValid } })
    },
    lastRequest: () => lastWriteRequest && copy(lastWriteRequest),
    sessionCount: () => sessions.size,
    invitations: () => ({ reads: invitationReads, writes: invitationWrites }),
    join() { collaborative = true },
    leave() { collaborative = false },
    disconnect(actor: string) {
      for (const channel of channels)
        if (channel.actor === actor && channel.ready) {
          channel.ready = false
          channel.onDisconnect()
        }
    },
    expireLease(id: string) { leases.delete(id) },
    dropReply() { dropNextCommandReply = true },
    dropBeforeAcceptance() { dropNextCommandBeforeAcceptance = true },
    staleResult() { staleNextCommandResult = true },
    cancellations: () => copy(cancellations),
    async redeliver(actor: string) {
      if (!delayedCommand) throw new Error('没有待重投的命令')
      return connector(actor).createCanvasApi(canvasId).command(delayedCommand)
    },
  }
}

beforeEach(() => {
  window.localStorage.clear(); window.sessionStorage.clear()
  vi.resetAllMocks()
  vi.stubGlobal('crypto', webcrypto)
  const success = (data: unknown) => ({ code: 'SUCCESS', data })
  legacy.graph.mockResolvedValue(success({ name: '个人', temp: false, thumbnailUrl: '', templateId: 0, taskStatus: 'FINISHED', versionNumber: '3', data: '{"nodes":[],"edges":[]}' }))
  legacy.models.mockResolvedValue(success([{ config: JSON.stringify({ text: { fixture: { label: '测试', maxPrompt: 20, params: [] } } }) }]))
  legacy.modelPermission.mockResolvedValue(success([])); legacy.tools.mockResolvedValue(success([]))
  legacy.tone.mockResolvedValue(success([]))
  legacy.publicTones.mockResolvedValue(success({ records: [], total: 0 }))
  legacy.prices.mockResolvedValue(success([]))
  legacy.dimensions.mockResolvedValue(null)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }))
})
afterEach(() => { vi.unstubAllGlobals() })

describe('shared collaboration with the sidebar closed', () => {
  it('shares only confirmed owner data and renames without writing a graph', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const owner = first.collaboration!.view
      const guest = second.collaboration!.view
      await expect(guest.share!('')).rejects.toMatchObject({ code: 'READ_ONLY' })
      await expect(guest.rename!('双端测试', '客人')).rejects.toMatchObject({ code: 'READ_ONLY' })
      await owner.rename!('双端测试', ' 新名称 ')
      await expect(owner.rename!('双端测试', '过期名称')).rejects.toThrow()
      expect(server.rename).toHaveBeenCalledTimes(1)
      await expect(owner.share!('')).resolves.toBe('share-code')
      expect(server.share).toHaveBeenCalledTimes(1)
      const [title, data] = server.share.mock.calls[0]
      expect(title).toBe('新名称')
      expect(JSON.parse(data)).toMatchObject(server.snapshot('1').graph)
      await owner.select(nodeId)
      owner.change(nodeId, '草稿')
      await expect(owner.share!('')).rejects.toMatchObject({ code: 'READ_ONLY' })
      expect(server.share).toHaveBeenCalledTimes(1)
      expect(server.committed()).toBe(0)
    } finally { first.dispose(); second.dispose() }
  })

  it('imports a simple template and its links as one synchronized command', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const ids = await first.collaboration!.view.graph!.apply({ type: 'importTemplate', nodes: [
        { id: 'group', type: 'group', position: { x: 0, y: 0 }, data: { title: '模板组' }, style: { width: 800, height: 600 } },
        { id: 'first', type: 'text', position: { x: 20, y: 20 }, parentId: 'group', extent: 'parent', data: { title: '模板文', value: '内容', params: {} } },
        { id: 'second', type: 'text', position: { x: 500, y: 0 }, data: { title: '下游', value: '结果', params: {} } },
      ], edges: [{ id: 'old-edge', source: 'first', target: 'second', sourceHandle: 'text_source', targetHandle: 'text_target' }] })
      expect(ids).toHaveLength(3)
      expect(server.committed()).toBe(1)
      const remote = second.store.getState()
      const group = remote.nodes.find(node => node.data.title === '模板组')
      const child = remote.nodes.find(node => node.data.title === '模板文')
      const target = remote.nodes.find(node => node.data.title === '下游')
      expect(child?.parentId).toBe(group?.id)
      expect(remote.edges.some(edge => edge.source === child?.id && edge.target === target?.id)).toBe(true)
      expect(server.lastRequest()!.operations).toHaveLength(4)
      await expect(first.collaboration!.view.graph!.apply({ type: 'importTemplate', nodes: [
        { id: 'blocked', type: 'text', position: { x: 0, y: 0 }, data: { futureReference: 'external' } },
      ], edges: [] })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
      expect(server.committed()).toBe(1)
    } finally { first.dispose(); second.dispose() }
  })

  it('exposes model, voice and process capabilities to a read-only Agent without offering unsupported writes', async () => {
    const model = { model_name: 'fixture', parameters: { gen_count: { default: 1, choices: [{ value: 1, label: '1' }] } }, senoir_parameters: {} }
    const mode = { name: 'fixture', models: { fixture: model } }
    legacy.models.mockResolvedValue({ code: 'SUCCESS', data: [{ config: JSON.stringify({
      text: { fixture: model }, image: { text_to_image: mode }, audio: { tts: mode },
    }) }] })
    const server = createServer(['2'])
    const context = createCanvasContext(canvasId, undefined, server.connector('2'))
    context.setOwnership('active')
    try {
      const agent = createCanvasAgentAdapter(context)
      const models = await agent.execute({ action: 'canvas.models.read', nodeType: 'image' }, undefined, 'models', 'conversation-1')
      expect(models).toMatchObject({ status: 'models', canvasId, nodeType: 'image', consistency: 'confirmed' })
      const voices = await agent.execute({ action: 'canvas.voices.read', nodeType: 'audio' }, undefined, 'voices', 'conversation-1')
      expect(voices).toMatchObject({ status: 'voices', canvasId, source: 'public', voices: [] })
      const capabilities = await agent.execute({ action: 'canvas.capabilities.read', kind: 'image_upscale' }, undefined, 'capabilities', 'conversation-1')
      expect(capabilities).toMatchObject({ status: 'capabilities', layout: ['grid', 'horizontal', 'vertical'], processes: [{ kind: 'image_upscale', available: false }] })
      expect(server.committed()).toBe(0)
      expect(legacy.update).not.toHaveBeenCalled()
    } finally { context.dispose() }
  })

  it.each(['text', 'image', 'video', 'audio'] as const)('creates a %s node with native defaults and publishes only confirmed media changes', async (type) => {
    const model = { model_name: 'fixture', parameters: {
      gen_count: { default: 1, choices: [1, 2].map(value => ({ value, label: String(value) })) },
    }, senoir_parameters: {} }
    const mode = { name: 'fixture', models: { fixture: model } }
    legacy.models.mockResolvedValue({ code: 'SUCCESS', data: [{ config: JSON.stringify({
      text: { fixture: model }, image: { text_to_image: mode }, video: { text_to_video: mode }, audio: { tts: mode },
    }) }] })
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const ui = first.collaboration!.view
      const graph = ui.graph!
      const [id] = await graph.apply({ type: 'create', nodeType: type, position: { x: 77, y: 91 } })
      const remote = () => second.store.getState().nodes.find(node => node.id === id)
      expect(remote()).toMatchObject({ type, position: { x: 77, y: 91 }, data: { value: '' } })
      const op = server.lastRequest()!.operations[0]
      expect(op).toMatchObject({ type: 'createNode', nodeId: id, nodeType: type })
      expect(op).not.toHaveProperty('copyFrom')
      expect(op).not.toHaveProperty('data.taskInfo')
      expect(op).not.toHaveProperty('data.product')
      const panel = nodeOperationsFor(ui)
      expect(() => panel.change(id, { prompt: '未持锁' })).toThrow()
      await ui.select(id)
      panel.change(id, { prompt: '待确认' })
      panel.change(id, { prompt: '原生面板' })
      panel.change(id, { title: '四类节点' })
      expect(ui.getState()).toMatchObject({ synchronized: false, nativePending: id })
      expect(remote()!.data.params).not.toMatchObject({ prompt: '原生面板' })
      await ui.release(id)
      expect(remote()!.data).toMatchObject({ params: { prompt: '原生面板' }, title: '四类节点' })
      expect(ui.getState()).toMatchObject({ synchronized: true, locked: false })
      expect(server.lastRequest()).toMatchObject({ lockMode: 'PREHELD', lockTokens: [{ nodeId: id }] })
      if (type !== 'text') {
        expect(remote()!.data.params).toMatchObject({ model: 'fixture' })
        const configure = { type: 'configure' as const, id, changes: { title: '测试媒体', prompt: '本地测试' },
          ...(type !== 'audio' ? { configuration: { params: { gen_count: 2 } } } : {}) }
        await expect(graph.apply(configure)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
        await ui.select(id)
        const oldVersion = graph.version()
        const controls = nodeOperationsFor(ui)
        const expired = controls.edit(id)
        await ui.release(id)
        await ui.select(id)
        await expect(expired.save(configure)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
        const edit = controls.edit(id)
        await expect(edit.save({ ...configure, id: 'other' })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
        expect(graph.version()).toBe(oldVersion)
        await edit.save(configure)
        await expect(edit.save(configure)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
        expect(server.lastRequest()).toMatchObject({ lockMode: 'PREHELD', lockTokens: [{ nodeId: id }] })
        expect(remote()!.data).toMatchObject({ title: '测试媒体', params: { prompt: '本地测试', ...(type !== 'audio' && { gen_count: 2 }) } })
        await expect(graph.apply(configure, oldVersion)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
        await expect(second.collaboration!.view.select(id)).rejects.toMatchObject({ code: 'NODE_LOCKED' })
        const url = 'https://assets.example.test/registered'
        legacy.dimensions.mockResolvedValue({ width: 500, height: 1000 })
        await ui.material!(id, async (active) => { expect(active()).toBe(true); return url })
        expect(remote()!.data).toMatchObject({ value: url, type: 'upload', params: { model: 'fixture', prompt: '' } })
        if (type !== 'audio') {
          expect(remote()!.data.dimensionMeta).toEqual({ sourceValue: url, status: 'valid', mode: 'auto' })
          expect(remote()!.width! / remote()!.height!).toBe(0.5)
        }
        const committed = graph.version()
        await ui.material!(id, async () => url)
        expect(graph.version()).toBe(committed)
        await ui.material!(id, async () => url + '-replacement')
        expect(remote()!.data).toMatchObject({ value: url + '-replacement', type: 'upload' })
        expect(server.lastRequest()).toMatchObject({ lockMode: 'PREHELD', lockTokens: [{ nodeId: id }] })
        await ui.history!.apply('undo')
        expect(remote()!.data.value).toBe(url)
        await ui.history!.apply('redo')
        expect(remote()!.data.value).toBe(url + '-replacement')
        await ui.release(id)
      }
      await graph.apply({ type: 'delete', ids: [id], edgeIds: [] })
      expect(remote()).toBeUndefined()
      expect(first.getInfo().readiness.capabilities.run).toBe(false)
      expect(legacy.update).not.toHaveBeenCalled()
      expect(legacy.graph).not.toHaveBeenCalled()
    } finally { first.dispose(); second.dispose() }
  })

  it.each(['disconnect', 'expire', 'release'] as const)('never publishes a late upload after %s', async (reason) => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      const [id] = await ui.graph!.apply({ type: 'create', nodeType: 'image', position: { x: 2, y: 3 } })
      await ui.select(id)
      await expect(ui.material!(id, async (active) => {
        if (reason === 'disconnect') server.disconnect('1')
        else if (reason === 'release') context.collaboration!.releaseView()
        else { server.expireLease(id); server.pulse() }
        expect(active()).toBe(false)
        return 'https://assets.example.test/late'
      })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
      expect(server.committed()).toBe(1)
      expect(server.snapshot('1').graph.nodes.find(node => node.id === id)?.data.value).toBe('')
    } finally { context.dispose() }
  })

  it('renews only live locks on Host acknowledgements and coalesces wake events', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('online'))
      expect(server.probes()).toBe(1)
      await ui.select(nodeId)
      server.pulse()
      expect(server.renewals).toEqual(['1'])
      await Promise.resolve()
      server.expireLease(nodeId)
      server.pulse()
      expect(ui.getState()).toMatchObject({ connected: true, locked: false, canDraft: false })
      expect(server.renewals).toEqual(['1'])
      await ui.select(nodeId)
      ui.change(nodeId, '本机草稿')
      server.pulse(false)
      await vi.waitFor(() => expect(ui.getState()).toMatchObject({ connected: false, locked: false, hasDraft: true, synchronized: false }))
    } finally { context.dispose() }
    window.dispatchEvent(new Event('online'))
    expect(server.probes()).toBe(1)
  })

  it('catches up on wake, respects a competing editor and acquires a fresh lock on demand', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const ui = first.collaboration!.view
      const other = second.collaboration!.view
      await ui.select(nodeId)
      server.disconnect('1')
      server.expireLease(nodeId)
      await other.select(nodeId)
      other.change(nodeId, '另一端提交'); await other.save(nodeId, '另一端提交')
      window.dispatchEvent(new Event('online'))
      await vi.waitFor(() => expect(ui.getState()).toMatchObject({ synchronized: true, locked: false }))
      expect(ui.getState().occupancy.get(nodeId)).toMatchObject({ userId: '2', owned: false })
      await expect(ui.select(nodeId)).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      await other.release(nodeId)
      await ui.select(nodeId)
      expect(ui.getState()).toMatchObject({ draft: '另一端提交', locked: true })
      server.pulse()
      expect(server.renewals.at(-1)).toBe('3')
      ui.change(nodeId, '恢复后提交'); await ui.save(nodeId, '恢复后提交')
      expect(server.snapshot('2').collaborationVersion).toBe('10')
      expect(server.snapshot('2').graph.nodes[0].data.value).toBe('恢复后提交')
    } finally { first.dispose(); second.dispose() }
  })

  it('ignores a late refresh failure from before a successful reconnect', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const api = connector.createCanvasApi(canvasId)
    connector.createCanvasApi = () => api
    const context = createCanvasContext(canvasId, undefined, connector)
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      const read = api.read
      let fail!: (error: Error) => void
      api.read = () => new Promise((_, reject) => { fail = reject })
      const stale = ui.retry()
      api.read = read
      server.disconnect('1')
      await ui.retry()
      fail(new CollaborationError('FORBIDDEN', '旧连接已关闭'))
      await expect(stale).rejects.toMatchObject({ code: 'FORBIDDEN' })
      expect(ui.getState()).toMatchObject({ connected: true, synchronized: true, canEdit: true })
    } finally { context.dispose() }
  })

  it('retries if the socket closes during the opening lock snapshot', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    vi.useFakeTimers()
    try {
      server.interruptNextLockRead()
      await context.initialize('read')
      const ui = context.collaboration!.view
      expect(ui.getState().connected).toBe(false)
      await vi.advanceTimersByTimeAsync(1000)
      expect(ui.getState().synchronized).toBe(true)
      await vi.advanceTimersByTimeAsync(10000)
      expect(server.probes()).toBe(0)
    } finally { context.dispose(); vi.useRealTimers() }
  })

  it('keeps the owner iframe and moves it from personal editing to collaboration when a member joins', async () => {
    const server = createServer([], true)
    const initial = server.snapshot('1').graph
    legacy.graph.mockResolvedValue({
      code: 'SUCCESS',
      data: { name: '个人画布', temp: false, thumbnailUrl: '', templateId: 0, taskStatus: 'FINISHED', versionNumber: '8', data: JSON.stringify(initial) },
    })
    const service = createCanvasServiceRuntime(server.connector('1'))
    const frame = document.createElement('iframe')
    const viewId = 'owner-view'
    frame.src = `${location.origin}/desktop-canvas/view?id=${canvasId}&viewId=${viewId}`
    document.body.append(frame)
    const unregister = service.registerView({ canvasId, viewId, frame })
    try {
      const binding = await service.attachView({ canvasId, viewId, viewWindow: frame.contentWindow!, viewDocument: frame.contentDocument! })
      const members = binding.members
      expect(members).toBeDefined()
      expect(binding.collaboration).toBeUndefined()
      const invitation = await members!.currentInvitation()
      expect(invitation).toMatchObject({ invitationId: '42', permission: 'EDITOR' })
      await members!.invite({ requestId: 'invite-test', expectedInvitationId: '42', quotaMode: 'UNLIMITED', limitPoints: null, canBackup: false })
      expect(server.invitations()).toEqual({ reads: 1, writes: 1 })
      const originalContext = binding.contextId
      server.join()
      members!.watch()
      await vi.waitFor(() => expect(binding.collaboration).toBeDefined())
      expect(binding.contextId).toBe(originalContext)
      expect(frame.isConnected).toBe(true)
      expect((await members!.list()).items).toMatchObject([{ userId: '2', status: 'ACTIVE' }])
      const ui = binding.collaboration!
      await vi.waitFor(() => expect(ui.getState()).toMatchObject({ status: 'ready', canEdit: true }))
      await ui.select(nodeId); ui.change(nodeId, '成员加入后编辑'); await ui.save(nodeId, '成员加入后编辑')
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('成员加入后编辑')
      expect(server.committed()).toBe(1)
      expect(legacy.update).not.toHaveBeenCalled()

      server.leave()
      members!.watch()
      await vi.waitFor(() => expect(ui.getState().collaborationActive).toBe(false))
      expect(binding.collaboration).toBe(ui)
      expect(server.sessionCount()).toBe(1)
      await ui.release(nodeId)
      members!.watch()
      await vi.waitFor(() => expect(binding.getReadiness()).toMatchObject({ phase: 'ready', version: '19', capabilities: { edit: true } }))
      expect(binding.collaboration).toBeUndefined()
      expect(server.sessionCount()).toBe(0)
      expect(binding.store.getState().nodes.find(node => node.id === nodeId)?.data.value).toBe('成员加入后编辑')
      expect(ui.getState().canEdit).toBe(false)
      server.join()
      members!.watch()
      await vi.waitFor(() => expect(binding.collaboration?.getState().canEdit).toBe(true))
      expect(binding.contextId).toBe(originalContext)
      expect(binding.collaboration).not.toBe(ui)
      await expect(ui.select(nodeId)).rejects.toMatchObject({ code: 'FRAME_INACTIVE' })
      expect(legacy.update).not.toHaveBeenCalled()

      unregister()
      await expect(members!.currentInvitation()).rejects.toMatchObject({ code: 'FRAME_INACTIVE' })
      await expect(members!.invite({ requestId: 'after-release', expectedInvitationId: '42', quotaMode: 'UNLIMITED', limitPoints: null, canBackup: false })).rejects.toMatchObject({ code: 'FRAME_INACTIVE' })
      expect(() => members!.watch()).toThrow()
      expect(server.invitations()).toEqual({ reads: 1, writes: 1 })
    } finally { unregister(); service.dispose(); frame.remove() }
  })

  it('returns a subscription-only resident to personal mode without opening or closing a session', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const api = connector.createCanvasApi(canvasId)
    const close = vi.spyOn(api, 'returnToPersonal')
    const open = vi.spyOn(api, 'createSession')
    const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi: () => api })
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const original = context.contextId
      server.leave()
      window.dispatchEvent(new Event('focus'))
      await vi.waitFor(() => expect(context.collaboration).toBeUndefined())
      expect((await context.initialize('edit')).contextId).toBe(original)
      const agent = createCanvasAgentAdapter(context)
      expect(await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'after-exit', 'old-conversation'))
        .toMatchObject({ status: 'read', version: '18', consistency: 'confirmed', nodes: [{ id: nodeId }] })
      expect(await agent.execute({ action: 'node.update', nodeId, expectedVersion: '8', changes: { text: '过期更新' } },
        undefined, 'stale-update', 'old-conversation')).toMatchObject({ status: 'rejected', error: { code: 'VERSION_CONFLICT' } })
      expect(legacy.update).not.toHaveBeenCalled()
      legacy.update.mockResolvedValueOnce({ code: 'SUCCESS', data: { versionNumber: '19' } })
      expect(await agent.execute({ action: 'node.update', nodeId, expectedVersion: '18', changes: { text: '回切后更新' } },
        undefined, 'personal-update', 'old-conversation')).toMatchObject({ status: 'saved', version: '19' })
      expect(legacy.update).toHaveBeenCalledTimes(1)
      expect(legacy.graph).not.toHaveBeenCalled()
      expect(open).not.toHaveBeenCalled()
      expect(close).not.toHaveBeenCalled()
    } finally { context.dispose() }
  })

  it('waits for a Host operation and keeps the native writer fenced until the final read', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const api = connector.createCanvasApi(canvasId)
    const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi: () => api })
    context.setOwnership('active')
    const operation = Promise.withResolvers<void>()
    const snapshot = Promise.withResolvers<CanvasSnapshot>()
    try {
      await context.initialize('read')
      const shared = context.collaboration!
      const read = vi.spyOn(api, 'read').mockReturnValueOnce(snapshot.promise)
      const work = context.guard.run(() => operation.promise, async () => {})
      server.leave()
      context.members!.watch()
      await vi.waitFor(() => expect(shared.view.getState().collaborationActive).toBe(false))
      expect(read).not.toHaveBeenCalled()
      expect(shared.view.getState().connected).toBe(true)
      operation.resolve()
      await work
      context.members!.watch()
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
      expect(context.getInfo().readiness.capabilities.edit).toBe(false)
      expect(context.store.getState().readOnly).toBe(true)
      await expect(shared.view.select(nodeId)).rejects.toMatchObject({ code: 'READ_ONLY' })
      snapshot.resolve(server.snapshot('1'))
      await vi.waitFor(() => expect(context.collaboration).toBeUndefined())
      expect(context.getInfo().readiness.capabilities.edit).toBe(true)
      expect(legacy.update).not.toHaveBeenCalled()
    } finally { operation.resolve(); snapshot.resolve(server.snapshot('1')); context.dispose() }
  })

  it('keeps the resident protected across a failed final read and an untrusted native version', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const api = connector.createCanvasApi(canvasId)
    const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi: () => api })
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const read = vi.spyOn(api, 'read')
      const handoff = vi.spyOn(context.collaboration!, 'returnToPersonal')
      server.leave()
      read.mockRejectedValueOnce(new CollaborationError('TRANSPORT_UNAVAILABLE', '离线', {}, true))
      context.members!.watch()
      await vi.waitFor(() => expect(context.collaboration?.view.getState().status).toBe('offline'))
      expect(handoff).toHaveBeenCalledTimes(1)
      expect(context.store.getState().readOnly).toBe(true)
      read.mockResolvedValueOnce({ ...server.snapshot('1'), versionNumber: undefined })
      context.members!.watch()
      await vi.waitFor(() => {
        expect(handoff).toHaveBeenCalledTimes(2)
        expect(context.collaboration?.view.getState().status).toBe('offline')
      })
      expect(context.store.getState().readOnly).toBe(true)
      context.members!.watch()
      await vi.waitFor(() => expect(context.collaboration).toBeUndefined())
      expect(context.getInfo().readiness).toMatchObject({ version: '18', capabilities: { edit: true } })
      expect(legacy.graph).not.toHaveBeenCalled()
    } finally { context.dispose() }
  })

  it.each(['lost reply', 'rejoin', 'refused'] as const)('rechecks the owner protocol after a %s during handoff', async (scenario) => {
    const server = createServer()
    const connector = server.connector('1')
    const api = connector.createCanvasApi(canvasId)
    const close = api.returnToPersonal
    const send = vi.spyOn(api, 'returnToPersonal').mockImplementationOnce(async (...args) => {
      if (scenario === 'refused') return { closed: false, collaborationActive: false, writeProtocol: 'COLLAB' }
      const receipt = await close(...args)
      if (scenario === 'lost reply') throw new Error('lost response')
      server.join()
      return receipt
    })
    const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi: () => api })
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const view = context.collaboration!.view
      await view.select(nodeId)
      await view.release(nodeId)
      server.leave()
      context.members!.watch()
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
      expect(context.collaboration).toBeDefined()
      expect(legacy.graph).not.toHaveBeenCalled()
      expect(context.store.getState().readOnly).toBe(true)
      if (scenario === 'lost reply') {
        context.members!.watch()
        await vi.waitFor(() => expect(context.collaboration).toBeUndefined())
        expect(send).toHaveBeenCalledTimes(1)
      } else {
        await vi.waitFor(() => expect(view.getState().connected).toBe(true))
        expect(view.getState().collaborationActive).toBe(scenario === 'rejoin')
      }
    } finally { context.dispose() }
  })

  it('does not expose the invitation entry to a non-owner view', async () => {
    const server = createServer()
    const service = createCanvasServiceRuntime(server.connector('2'))
    const frame = document.createElement('iframe')
    const viewId = 'member-view'
    frame.src = `${location.origin}/desktop-canvas/view?id=${canvasId}&viewId=${viewId}`
    document.body.append(frame)
    const unregister = service.registerView({ canvasId, viewId, frame })
    try {
      const binding = await service.attachView({ canvasId, viewId, viewWindow: frame.contentWindow!, viewDocument: frame.contentDocument! })
      expect(binding.members).toBeUndefined()
      expect(await binding.usage!('1')).toMatchObject({ canvas_id: canvasId, subject_user_id: '2' })
      expect(binding.collaboration).toBeDefined()
      expect(await binding.collaboration!.quota()).toMatchObject({ remainingPoints: 0 })
      expect(server.invitations()).toEqual({ reads: 0, writes: 0 })
    } finally { unregister(); service.dispose(); frame.remove() }
  })

  it('stops reconnecting when a member leave response is unknown', async () => {
    const server = createServer()
    const connector = server.connector('2')
    const api = connector.createCanvasApi(canvasId)
    const leave = vi.fn().mockRejectedValue(new Error('lost reply'))
    Object.assign(api.members, { leave })
    connector.createCanvasApi = () => api
    const subscribe = vi.spyOn(api, 'subscribe')
    const context = createCanvasContext(canvasId, undefined, connector)
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const collaboration = context.collaboration!
      await expect(collaboration.view.leave!()).rejects.toMatchObject({ code: 'MEMBERSHIP_RESULT_UNKNOWN' })
      expect(leave).toHaveBeenCalledOnce()
      const count = subscribe.mock.calls.length
      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('focus'))
      await new Promise(resolve => setTimeout(resolve, 30))
      expect(subscribe).toHaveBeenCalledTimes(count)
      await expect(collaboration.view.leave!()).rejects.toMatchObject({ code: 'EDITOR_BUSY' })
      expect(leave).toHaveBeenCalledOnce()
      await expect(collaboration.view.resolveLeave!()).rejects.toMatchObject({ code: 'MEMBERSHIP_RESULT_UNKNOWN' })
      expect(subscribe).toHaveBeenCalledTimes(count)
      expect(collaboration.ready()).toBe(false)
    } finally { context.dispose() }
  })

  it('clears access when an explicit leave check finds the member has already left', async () => {
    const server = createServer()
    const connector = server.connector('2')
    const api = connector.createCanvasApi(canvasId)
    const leave = vi.fn().mockRejectedValue(new Error('lost reply'))
    Object.assign(api.members, { leave })
    connector.createCanvasApi = () => api
    const read = vi.spyOn(api, 'read')
    const context = createCanvasContext(canvasId, undefined, connector)
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const collaboration = context.collaboration!
      await expect(collaboration.view.leave!()).rejects.toMatchObject({ code: 'MEMBERSHIP_RESULT_UNKNOWN' })
      read.mockRejectedValueOnce(new CollaborationError('FORBIDDEN', '已退出'))
      await collaboration.view.resolveLeave!()
      expect(context.getInfo().readiness.capabilities.read).toBe(false)
      expect(context.store.getState().nodes).toHaveLength(0)
      expect(leave).toHaveBeenCalledOnce()
    } finally { context.dispose() }
  })

  it('retains an unknown leave across a resident runtime restart without reconnecting', async () => {
    const server = createServer()
    const connector = server.connector('2')
    const api = connector.createCanvasApi(canvasId)
    const leave = vi.fn().mockRejectedValue(new Error('lost reply'))
    Object.assign(api.members, { leave })
    connector.createCanvasApi = () => api
    const subscribe = vi.spyOn(api, 'subscribe')
    const first = createCanvasContext(canvasId, undefined, connector)
    first.setOwnership('active')
    let second: ReturnType<typeof createCanvasContext> | undefined
    try {
      await first.initialize('read')
      await expect(first.collaboration!.view.leave!()).rejects.toMatchObject({ code: 'MEMBERSHIP_RESULT_UNKNOWN' })
      first.dispose()
      const count = subscribe.mock.calls.length
      second = createCanvasContext(canvasId, undefined, connector)
      second.setOwnership('active')
      await second.initialize('read')
      expect(second.collaboration!.view.getState().leaveUncertain).toBe(true)
      expect(subscribe).toHaveBeenCalledTimes(count)
      await expect(second.collaboration!.view.resolveLeave!()).rejects.toMatchObject({ code: 'MEMBERSHIP_RESULT_UNKNOWN' })
      expect(subscribe).toHaveBeenCalledTimes(count)
      expect(leave).toHaveBeenCalledOnce()
    } finally { first.dispose(); second?.dispose() }
  })

  it('starts a backup only for a synchronized member with the current backup permission', async () => {
    const server = createServer()
    const connector = server.connector('2')
    const api = connector.createCanvasApi(canvasId)
    const read = api.read
    let allowed = true
    api.read = async (minimum) => {
      const value = await read(minimum); return { ...value, permissions: { ...value.permissions, canBackup: allowed } }
    }
    const request = vi.fn()
    Object.assign(api, { copies: (storage: Storage) => new CanvasCopies(canvasId, '2', storage, request, 'test') })
    connector.createCanvasApi = () => api
    const context = createCanvasContext(canvasId, undefined, connector)
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const collaboration = context.collaboration!
      expect(collaboration.view.getState().backupAvailable).toBe(true)
      const original = collaboration.view.backup!.prepare('副本')
      expect(original.intent.expectedCanvasVersion).toBe(server.snapshot('2').collaborationVersion)
      allowed = false
      await collaboration.refresh()
      expect(collaboration.view.getState().backupAvailable).toBe(false)
      await expect(collaboration.view.backup!.resolve(original, false, true)).rejects.toMatchObject({ code: 'READ_ONLY' })
      expect(request).not.toHaveBeenCalled()
    } finally { context.dispose() }
  })

  it('shows an unpublished draft only on the editing desktop and returns to synced after discard', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await first.initialize('read'); await second.initialize('read')
      const editor = first.collaboration!.view
      const observer = second.collaboration!.view
      const labels = () => [...container.querySelectorAll('button[aria-label^="查看协作者"]')].map(item => item.getAttribute('aria-label'))
      const synced = '查看协作者：2 人在线，已同步'
      await act(async () => root.render([editor, observer].map((collaboration, key) =>
        createElement(NativeCollaborationControls, { key, collaboration }))))
      expect(labels()).toEqual([synced, synced])
      await act(async () => { await editor.select(nodeId); editor.change(nodeId, '临时内容') })
      expect(labels()).toEqual(['查看协作者：2 人在线，同步中…', synced])
      expect(observer.getState().occupancy.get(nodeId)).toEqual({ userId: '1', displayName: '成员1', owned: false })
      expect(second.store.getState().nodes[0].data.value).toBe('初始内容')
      await act(async () => { editor.discard(nodeId); await editor.release(nodeId) })
      expect(labels()).toEqual([synced, synced])
      expect(observer.getState().occupancy.size).toBe(0)
      expect(server.committed()).toBe(0)
      await act(async () => server.disconnect('1'))
      expect(labels()).toEqual(['查看协作者：正在恢复连接，连接中', synced])
      await act(async () => editor.retry())
      expect(labels()).toEqual([synced, synced])
    } finally {
      await act(async () => root.unmount())
      first.dispose(); second.dispose()
    }
  })

  it('releases an iframe lock and accepts a subsequent Host edit without the sidebar', async () => {
    const server = createServer()
    const runtime = createCanvasServiceRuntime(server.connector('1'))
    const frame = document.createElement('iframe')
    const viewId = 'editor'
    frame.src = location.origin + '/desktop-canvas/view?id=' + canvasId + '&viewId=' + viewId
    document.body.append(frame)
    const release = runtime.registerView({ canvasId, viewId, frame })
    try {
      const binding = await runtime.attachView({ canvasId, viewId, viewWindow: frame.contentWindow!, viewDocument: frame.contentDocument! })
      const ui = binding.collaboration!
      await ui.select(nodeId)
      expect(ui.getState().locked).toBe(true)
      release()
      await vi.waitFor(() => expect(ui.getState().locked).toBe(false))
      await expect(ui.select(nodeId)).rejects.toMatchObject({ code: 'FRAME_INACTIVE' })
      await expect(ui.graph!.apply({ type: 'delete', ids: [nodeId], edgeIds: [] })).rejects.toMatchObject({ code: 'FRAME_INACTIVE' })
      const target = { canvasId, sessionId: 'original', expectedContextId: binding.contextId }
      const read = await runtime.execute({ ...target, operation: { action: 'canvas.read', nodeIds: [nodeId] } })
      expect(read).toMatchObject({ version: '8', consistency: 'confirmed' })
      const result = await runtime.execute({ ...target, requestId: 'after-close', operation: {
        action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '关闭后写入' },
      } })
      expect(result).toMatchObject({ status: 'saved', version: '9' })
      expect(server.committed()).toBe(1)
    } finally { release(); runtime.dispose(); frame.remove() }
  })

  it('does not expose the cached graph or draft after a desktop account switch', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const api = connector.createCanvasApi(canvasId)
    const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi: () => api })
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      await ui.select(nodeId)
      ui.change(nodeId, '账号一的草稿')
      api.ensureIdentity = async () => { throw new CollaborationError('ACTOR_CHANGED', '账号已变化') }
      const result = await createCanvasAgentAdapter(context).execute({ action: 'canvas.read' }, undefined, 'inspect', 'conversation-1')
      expect(result).toMatchObject({ status: 'rejected', error: { code: 'AUTH_REQUIRED' } })
      expect(context.store.getState().nodes).toEqual([])
      expect(ui.getState()).toMatchObject({ status: 'error', connected: false, synchronized: false, people: { items: [] }, occupancy: new Map(), canEdit: false, saving: false, locked: false })
      expect(ui.getState().draft).toBeUndefined()
      expect(context.getInfo().readiness.capabilities.read).toBe(false)
      expect(server.committed()).toBe(0)
    } finally { context.dispose() }
  })

  it('blocks an already mounted personal editor when the write protocol changes', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const api = connector.createCanvasApi(canvasId)
    api.read = vi.fn()
      .mockResolvedValueOnce({ ...server.snapshot('1'), writeProtocol: 'LEGACY', collaborationActive: false })
      .mockImplementation(async () => server.snapshot('1'))
    const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi: () => api })
    context.setOwnership('active')
    try {
      const notify = vi.fn()
      context.setFeedback({ error: notify, showCapacityLimit: vi.fn(), notifyAuthExpired: vi.fn(), notifyCanvasLoadError: vi.fn() })
      await context.initialize('read')
      expect(legacy.graph).toHaveBeenCalledOnce()
      expect(context.collaboration).toBeUndefined()
      await expect(context.store.getState().actions.partialUpdate(canvasId, { deleteNodeIds: ['removed'] })).rejects.toMatchObject({ code: 'READ_ONLY', requestPhase: 'not_sent' })
      expect(context.getInfo().readiness.capabilities.edit).toBe(false)
      expect(legacy.update).not.toHaveBeenCalled()
      expect(context.store.getState().agentPersistenceIssue).toBeNull()
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('未发送'))
      context.members!.watch()
      await vi.waitFor(() => expect(context.collaboration).toBeDefined())
      expect(context.getInfo().readiness.capabilities).toMatchObject({ read: true, edit: true })
      const ui = context.collaboration!.view
      await ui.select(nodeId); ui.change(nodeId, '切换协同后保存'); await ui.save(nodeId, '切换协同后保存')
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('切换协同后保存')
      expect(server.committed()).toBe(1)
      expect(legacy.update).not.toHaveBeenCalled()
    } finally { context.dispose() }
  })

  it('keeps the persistence fence when the protocol check fails without confirming a switch', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const api = connector.createCanvasApi(canvasId)
    api.read = async () => ({ ...server.snapshot('1'), writeProtocol: 'LEGACY', collaborationActive: false })
    api.readState = async () => { throw new CollaborationError('TRANSPORT_UNAVAILABLE', '无法确认画布协议', {}, true) }
    const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi: () => api })
    context.setOwnership('active')
    try {
      await context.initialize('read')
      await expect(context.store.getState().actions.partialUpdate(canvasId, { deleteNodeIds: ['removed'] })).rejects.toMatchObject({ code: 'TRANSPORT_UNAVAILABLE' })
      expect(context.store.getState().agentPersistenceIssue).toMatchObject({ code: 'SAVE_REJECTED' })
      expect(context.collaboration).toBeUndefined()
      expect(legacy.update).not.toHaveBeenCalled()
    } finally { context.dispose() }
  })

  it('rejects asset preflight when a personal canvas switches to collaboration', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const api = connector.createCanvasApi(canvasId)
    api.read = async () => ({ ...server.snapshot('1'), writeProtocol: 'LEGACY', collaborationActive: false })
    const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi: () => api })
    context.setOwnership('active')
    try {
      await context.initialize('edit')
      const version = context.getInfo().readiness.version!
      await expect(context.verifyAssetImport(version)).rejects.toMatchObject({ code: 'READ_ONLY' })
      expect(context.getInfo().readiness.capabilities.edit).toBe(false)
      expect(legacy.update).not.toHaveBeenCalled()
      expect(server.committed()).toBe(0)
    } finally { context.dispose() }
  })

  it('rejects shared asset import without a prior session read before reading or uploading an attachment', async () => {
    vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', 'test')
    const { registerCanvasAssetTools } = await import('../../src/host/canvas-asset-tools')
    const server = createServer()
    const service = createCanvasServiceRuntime(server.connector('1'))
    const definitions = new Map<string, { execute(input: object, context: object): Promise<string> }>()
    const readImage = vi.fn()
    const uploadMedia = vi.fn()
    const registerMedia = vi.fn()
    const ctx = {
      tools: { register(tool: { name: string; execute(input: object, context: object): Promise<string> }) {
        definitions.set(tool.name, tool)
        return () => { definitions.delete(tool.name) }
      } },
      effect: (work: () => () => void) => work(),
      attachments: { readImage },
    }
    const bridge = {
      async ensureContext(sessionId: string, id: string, capability: 'read' | 'edit' | 'run', _request: string, signal: AbortSignal) {
        return { ...await service.ensureContext({ canvasId: id, capability, signal }), sessionId, connectionId: 'test-connection' }
      },
      dispatch(target: { canvasId: string; contextId: string; sessionId: string }, requestId: string, operation: Parameters<typeof service.execute>[0]['operation'], signal: AbortSignal) {
        return service.execute({
          canvasId: target.canvasId,
          expectedContextId: target.contextId,
          sessionId: target.sessionId,
          requestId,
          operation,
          signal,
        })
      },
    }
    registerCanvasAssetTools(ctx as never, bridge as never, { getIdentity: async () => ({ userId: '1' }), uploadMedia, registerMedia } as never)
    const image = { attachmentId: 'image-1', mediaType: 'image/png', bytes: 3, width: 1, height: 1, name: 'test.png' }
    const session = { id: 'asset-session', deriveMessages: () => [{ role: 'user', content: [{ type: 'image', attachment: image }] }] }
    const run = (callId = 'asset-call') => definitions.get('canvas_asset_import')!.execute({ canvasId, expectedVersion: '8', source: { type: 'attachment', attachmentId: image.attachmentId } },
      { callId, agent: { id: session.id, session }, signal: new AbortController().signal }).then(JSON.parse)
    try {
      const first = await run()
      expect(first).toMatchObject({ status: 'rejected', error: { code: 'VERSION_CONFLICT' } })
      expect(await run()).toEqual(first)
      expect(readImage).not.toHaveBeenCalled()
      expect(uploadMedia).not.toHaveBeenCalled()
      expect(registerMedia).not.toHaveBeenCalled()
      expect(server.committed()).toBe(0)
      const info = await service.ensureContext({ canvasId, capability: 'read' })
      expect(await service.execute({ canvasId, expectedContextId: info.contextId, sessionId: session.id, requestId: 'asset-read', operation: { action: 'canvas.read' } })).toMatchObject({ status: 'read', version: '8' })
      readImage.mockResolvedValue({ ref: image, data: Buffer.from([1, 2, 3]) })
      uploadMedia.mockResolvedValue({ ...image, url: 'https://example.test/existing.png' })
      registerMedia.mockResolvedValue({ status: 'registered' })
      const saved = await run('asset-authorized')
      expect(saved).toMatchObject({ status: 'saved', version: '9', assetRegistration: { status: 'registered' } })
      expect(await run('asset-authorized')).toEqual(saved)
      expect(readImage).toHaveBeenCalledTimes(1)
      expect(uploadMedia).toHaveBeenCalledTimes(1)
      expect(registerMedia).toHaveBeenCalledTimes(1)
      expect(server.snapshot('1').graph.nodes.find(item => item.id === saved.affectedNodeIds[0])?.data).toMatchObject({ value: 'https://example.test/existing.png', type: 'upload' })
      expect(server.committed()).toBe(1)
    } finally { service.dispose(); vi.unstubAllEnvs() }
  })

  it.each(['1', '2'])('runs registered Host tools in the original conversation for owner or invited editor %s', async (actor) => {
    const server = createServer()
    const service = createCanvasServiceRuntime(server.connector(actor))
    const definitions = new Map<string, { execute(input: object, context: object): Promise<string> }>()
    const ctx = {
      tools: { register(tool: { name: string; execute(input: object, context: object): Promise<string> }) {
        definitions.set(tool.name, tool)
        return () => { definitions.delete(tool.name) }
      } },
      effect: (work: () => () => void) => work(),
    }
    const bridge = {
      async ensureContext(sessionId: string, id: string, capability: 'read' | 'edit' | 'run', _request: string, signal: AbortSignal, refresh?: boolean) {
        const input = { canvasId: id, capability, signal }
        const info = await (refresh ? service.reloadContext(input) : service.ensureContext(input))
        return { ...info, sessionId, connectionId: 'test-connection' }
      },
      dispatch(target: { canvasId: string; contextId: string; sessionId: string }, requestId: string, operation: Parameters<typeof service.execute>[0]['operation'], signal: AbortSignal) {
        return service.execute({
          canvasId: target.canvasId,
          expectedContextId: target.contextId,
          sessionId: target.sessionId,
          requestId,
          operation,
          signal,
        })
      },
    }
    registerCanvasGraphTools(ctx as never, bridge as never)
    registerCanvasTools(ctx as never, bridge as never, {
      createCanvas: async () => { throw new Error('Unexpected canvas creation') },
      getCanvas: async () => { throw new Error('Unexpected legacy summary read') },
    } as never)
    const execute = (name: string, input: object, callId: string, sessionId = 'historic-conversation') =>
      definitions.get(name)!.execute(input, { callId, agent: { id: sessionId }, signal: new AbortController().signal }).then(JSON.parse)
    try {
      const summary = await execute('canvas_get', { canvasId }, 'summary-read', 'summary-only')
      expect(summary).toMatchObject({ canvasId, nodeCount: 3 })
      expect(summary).not.toHaveProperty('version')
      const guessed = await execute('canvas_node_edit', { canvasId, expectedVersion: '8', action: 'update', nodeId, changes: { text: '摘要不授权' } }, 'summary-write', 'summary-only')
      expect(guessed).toMatchObject({ status: 'rejected', error: { code: 'VERSION_CONFLICT' } })
      expect(server.committed()).toBe(0)
      const read = await execute('canvas_get', { canvasId, view: 'nodes', nodeIds: [nodeId] }, 'historic-read')
      expect(read).toMatchObject({ status: 'read', version: '8', consistency: 'confirmed', source: 'plugin-service', nodes: [{ id: nodeId, text: '初始内容' }] })
      expect(typeof read.requestId).toBe('string'); expect(typeof read.address).toBe('string')
      const rawOldInput = { canvasId, expectedVersion: '8', action: 'update', nodeId, changes: { text: '旧对话继续编辑' } }
      const saved = await execute('canvas_node_edit', rawOldInput, 'historic-write')
      expect(saved).toMatchObject({ status: 'saved', canvasId, version: '9', affectedNodeIds: [nodeId], unchanged: false })
      expect(typeof saved.requestId).toBe('string'); expect(typeof saved.address).toBe('string')
      expect(saved).not.toHaveProperty('completed')
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('旧对话继续编辑')
      expect(await execute('canvas_node_edit', rawOldInput, 'historic-write')).toEqual(saved)
      expect(server.committed()).toBe(1)
      const unbound = await execute('canvas_node_edit', { ...rawOldInput, expectedVersion: '9' }, 'other-write', 'another-conversation')
      expect(unbound).toMatchObject({ status: 'rejected', error: { code: 'VERSION_CONFLICT' } })
      expect(server.committed()).toBe(1)
      expect(await execute('canvas_get', { canvasId, view: 'nodes', nodeIds: [nodeId, 'other'] }, 'historic-graph-read')).toMatchObject({ status: 'read', version: '9' })
      const addArgs = { canvasId, expectedVersion: '9', action: 'add', node: { type: 'text', changes: { text: '旧格式新建' } } }
      const added = await execute('canvas_node_edit', addArgs, 'historic-add')
      expect(added).toMatchObject({ status: 'saved', version: '10' })
      expect(await execute('canvas_node_edit', addArgs, 'historic-add')).toEqual(added)
      const edgeArgs = { canvasId, expectedVersion: '10', action: 'add', connection: { sourceNodeId: added.affectedNodeIds[0], targetNodeId: 'other' } }
      const edge = await execute('canvas_edges', edgeArgs, 'historic-edge')
      expect(edge).toMatchObject({ status: 'saved', version: '11' })
      expect(edge.affectedEdgeIds).toHaveLength(1)
      expect(await execute('canvas_edges', edgeArgs, 'historic-edge')).toEqual(edge)
      expect(server.committed()).toBe(3)
      expect(legacy.graph).not.toHaveBeenCalled(); expect(legacy.update).not.toHaveBeenCalled()
    } finally { service.dispose() }
  })

  it.each(['current', 'changed', 'detached'])('offers one manual creation after explicit takeover (%s)', async (scenario) => {
    const server = createServer()
    const connector = server.connector('1')
    const api = connector.createCanvasApi(canvasId)
    const createSession = vi.fn(async (input: Parameters<typeof api.createSession>[0]) => {
      if (!input.takeover) throw new CollaborationError('TAKEOVER_REQUIRED', '已占用', { currentSessionEpoch: '12' })
      return api.createSession(input)
    })
    const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi: () => ({ ...api, createSession }) })
    context.setOwnership('active')
    const warning = vi.spyOn(toast, 'warning').mockReturnValue(1)
    const active = vi.spyOn(binding, 'getCanvasViewBinding')
    const select = vi.fn()
    try {
      await context.initialize('read')
      const view = context.collaboration!.view
      active.mockReturnValue({ collaboration: view } as binding.CanvasViewBinding)
      await addSharedNode(view, { type: 'create', nodeType: 'text', position: { x: 5, y: 7 } }, select)
      expect(server.committed()).toBe(0)
      expect(createSession).toHaveBeenCalledOnce()
      const action = warning.mock.calls.at(-1)?.[1]?.action
      if (!action || !('onClick' in action)) throw new Error('Missing takeover action')
      if (scenario === 'changed') vi.spyOn(view.graph!, 'version').mockReturnValue('9999')
      if (scenario === 'detached') active.mockReturnValue(undefined)
      const click = action.onClick
      click({} as React.MouseEvent<HTMLButtonElement>)
      click({} as React.MouseEvent<HTMLButtonElement>)
      if (scenario === 'current') {
        await vi.waitFor(() => expect(select).toHaveBeenCalledOnce())
        expect(createSession.mock.calls[1]?.[0]).toMatchObject({ takeover: true, expectedSessionEpoch: '12' })
        expect(server.committed()).toBe(1)
      } else {
        expect(createSession).toHaveBeenCalledOnce()
        expect(select).not.toHaveBeenCalled()
      }
    } finally {
      warning.mockRestore()
      active.mockRestore()
      context.dispose()
    }
  })

  it('uses the observed epoch only on explicit takeover and never on a normal refresh', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const api = connector.createCanvasApi(canvasId)
    const original = api.createSession
    const calls: Array<{ takeover?: boolean; expectedSessionEpoch?: string }> = []
    const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi: () => ({
      ...api, async createSession(input) {
        calls.push(input)
        if (!input.takeover) throw new CollaborationError('TAKEOVER_REQUIRED', '已占用', { currentSessionEpoch: '12' })
        return original()
      },
    }) })
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const view = context.collaboration!.view
      await expect(view.select(nodeId)).rejects.toMatchObject({ code: 'READ_ONLY' })
      expect(view.getState().takeoverAvailable).toBe(true)
      await view.retry()
      expect(calls).toHaveLength(1)
      await view.takeOver!()
      expect(calls[1]).toMatchObject({ takeover: true, expectedSessionEpoch: '12' })
      expect(view.getState()).toMatchObject({ takeoverAvailable: false, synchronized: true })
      await expect(view.takeOver!()).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
      expect(server.committed()).toBe(0)
    } finally { context.dispose() }
  })

  it('allows confirmed reading but denies editing for a read-only collaborator', async () => {
    const server = createServer(['2'])
    const context = createCanvasContext(canvasId, undefined, server.connector('2'))
    context.setOwnership('active')
    try {
      const info = await context.initialize('read')
      expect(info.readiness.capabilities).toMatchObject({ read: true, edit: false })
      const agent = createCanvasAgentAdapter(context)
      expect(await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'readonly-read', 'conversation-2')).toMatchObject({
        status: 'read', version: '8', consistency: 'confirmed', nodes: [{ id: nodeId, text: '初始内容' }],
      })
      const write = await agent.execute({ action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '不能写入' } }, undefined, 'readonly-write', 'conversation-2')
      expect(write).toMatchObject({ status: 'rejected', error: { code: 'READ_ONLY' } })
      expect(context.collaboration!.view.getState()).toMatchObject({ canEdit: false })
      await expect(context.collaboration!.view.select(nodeId)).rejects.toMatchObject({ code: 'READ_ONLY' })
      expect(server.sessionCount()).toBe(0)
      expect(server.committed()).toBe(0)
    } finally { context.dispose() }
  })

  it('renews an active lease and recovers a scoped draft after closing and reopening the context', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const openChannel = connector.createChannel
    const renewals: JsonObject[] = []
    connector.createChannel = (...args) => {
      const channel = openChannel(...args)
      const rpc = channel.rpc
      channel.rpc = async (type, input) => {
        if (type === 'lock.renew') renewals.push(input)
        return rpc(type, input)
      }
      return channel
    }
    const open = async (actor: string) => {
      const context = createCanvasContext(canvasId, undefined, actor === '1' ? connector : server.connector(actor))
      context.setOwnership('active')
      await context.initialize('read')
      return context
    }
    vi.useFakeTimers()
    const original = await open('1')
    try {
      const view = original.collaboration!.view
      await view.select(nodeId)
      view.change(nodeId, '临时草稿')
      expect(view.getState().synchronized).toBe(false)
      view.discard(nodeId)
      expect(view.getState().synchronized).toBe(true)
      server.pulse()
      await vi.advanceTimersByTimeAsync(5000)
      server.pulse()
      expect(renewals).toMatchObject([{ nodeId, editActivity: true }, { nodeId, editActivity: false }])
      view.change(nodeId, '重开后保留')
    } finally { original.dispose(); vi.useRealTimers() }
    const other = await open('2')
    try {
      expect(other.collaboration!.view.getState().selectedId).toBeUndefined()
      expect(other.store.getState().nodes[0].data.value).toBe('初始内容')
    } finally { other.dispose() }
    const reopened = await open('1')
    try {
      const view = reopened.collaboration!.view
      expect(view.getState()).toMatchObject({ locked: false, selectedId: nodeId, draft: '重开后保留' })
      expect(server.committed()).toBe(0)
      await view.select(nodeId)
      await view.save(nodeId, '重开后保留')
    } finally { reopened.dispose() }
    const confirmed = await open('2')
    try {
      const state = confirmed.store.getState()
      expect(state.nodes[0].data).toMatchObject({ value: '重开后保留', extra: 'keep' })
      expect(state.nodes.map(node => node.id)).toContain('virtual-1')
      expect(state.edges.map(edge => edge.id)).toContain('virtual-edge-1')
    } finally { confirmed.dispose() }
  })

  it('coalesces successive native edits and keeps the Agent on the confirmed graph until saving', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      const agent = createCanvasAgentAdapter(context)
      await ui.select(nodeId)
      ui.change(nodeId, '第一笔')
      ui.change(nodeId, '第二笔')
      ui.change(nodeId, '最后一笔')
      expect(ui.getState()).toMatchObject({ canDraft: true, hasDraft: true, conflict: false, synchronized: false })
      expect(server.committed()).toBe(0)
      expect(await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'native-read', 'native-chat'))
        .toMatchObject({ status: 'read', version: '8', nodes: [{ id: nodeId, text: '初始内容' }] })
      expect(await agent.execute({ action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '覆盖草稿' } }, undefined, 'native-write', 'native-chat'))
        .toMatchObject({ status: 'rejected', error: { code: 'EDITOR_BUSY' } })
      await vi.waitFor(() => expect(server.committed()).toBe(1), { timeout: 3000 })
      await vi.waitFor(() => expect(ui.getState()).toMatchObject({ hasDraft: false, synchronized: true }))
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('最后一笔')
      expect(context.store.getState().nodes[0].data.value).toBe('最后一笔')
    } finally { context.dispose() }
  })

  it('keeps later input while an earlier autosave is awaiting its response', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const createApi = connector.createCanvasApi
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let started!: () => void
    const sent = new Promise<void>((resolve) => { started = resolve })
    let delayed = false
    connector.createCanvasApi = (id) => {
      const api = createApi(id)
      const send = api.command
      api.command = async (request) => {
        if (!delayed) { delayed = true; started(); await gate }
        return send(request)
      }
      return api
    }
    const context = createCanvasContext(canvasId, undefined, connector)
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      await ui.select(nodeId)
      ui.change(nodeId, '第一次输入')
      await sent
      expect(ui.getState()).toMatchObject({ saving: true, canDraft: true, hasDraft: true, synchronized: false })
      expect(context.store.getState().nodes[0].data.value).toBe('初始内容')
      ui.change(nodeId, '请求中继续输入')
      expect(ui.getState().draft).toBe('请求中继续输入')
      release()
      await vi.waitFor(() => expect(server.snapshot('1').graph.nodes[0].data.value).toBe('请求中继续输入'), { timeout: 3000 })
      await vi.waitFor(() => expect(ui.getState()).toMatchObject({ hasDraft: false, synchronized: true }))
      expect(server.committed()).toBe(2)
      expect(context.store.getState().nodes[0].data.value).toBe('请求中继续输入')
    } finally { release(); context.dispose() }
  })

  it('saves the selected draft before switching nodes and before releasing on an empty canvas', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      await ui.select(nodeId)
      ui.change(nodeId, '切换前的文本')
      await ui.select('other')
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('切换前的文本')
      expect(ui.getState()).toMatchObject({ selectedId: 'other', locked: true, hasDraft: false })
      expect(ui.getState().occupancy.has(nodeId)).toBe(false)
      ui.change('other', '放锁前的文本')
      await ui.release('other')
      expect(server.snapshot('1').graph.nodes[1].data.value).toBe('放锁前的文本')
      expect(ui.getState()).toMatchObject({ locked: false, hasDraft: false })
      expect(ui.getState().occupancy.size).toBe(0)
      expect(server.committed()).toBe(2)
    } finally { context.dispose() }
  })

  it('continues saving the original node when the destination is locked by another user', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const ui = first.collaboration!.view
      await ui.select(nodeId)
      await second.collaboration!.view.select('other')
      ui.change(nodeId, '切换失败后继续保存')
      await expect(ui.select('other')).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      expect(ui.getState()).toMatchObject({ selectedId: nodeId, locked: true, hasDraft: true })
      await vi.waitFor(() => expect(server.snapshot('1').graph.nodes[0].data.value).toBe('切换失败后继续保存'), { timeout: 3000 })
      await vi.waitFor(() => expect(ui.getState()).toMatchObject({ selectedId: nodeId, locked: true, hasDraft: false }))
      expect(server.committed()).toBe(1)
    } finally { first.dispose(); second.dispose() }
  })

  it('keeps later text locally when the sidebar closes during an in-flight autosave', async () => {
    const server = createServer()
    const connector = server.connector('1')
    const createApi = connector.createCanvasApi
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let started!: () => void
    const sent = new Promise<void>((resolve) => { started = resolve })
    let delayed = false
    connector.createCanvasApi = (id) => {
      const api = createApi(id)
      const send = api.command
      api.command = async (request) => {
        if (!delayed) { delayed = true; started(); await gate }
        return send(request)
      }
      return api
    }
    const context = createCanvasContext(canvasId, undefined, connector)
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      await ui.select(nodeId)
      ui.change(nodeId, '发送中的文本')
      await sent
      ui.change(nodeId, '关闭前的后续输入')
      context.collaboration!.releaseView()
      release()
      await vi.waitFor(() => expect(ui.getState().locked).toBe(false), { timeout: 3000 })
      await new Promise(resolve => setTimeout(resolve, 800))
      expect(server.committed()).toBe(1)
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('发送中的文本')
      expect(ui.getState()).toMatchObject({ draft: '关闭前的后续输入', hasDraft: true, synchronized: false, locked: false })
      await ui.select(nodeId)
      await ui.save(nodeId, '关闭前的后续输入')
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('关闭前的后续输入')
    } finally { release(); context.dispose() }
  })

  it('keeps an unsaved draft after closing a view without submitting it in the background', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      await ui.select(nodeId)
      ui.change(nodeId, '侧栏关闭草稿')
      context.collaboration!.releaseView()
      await vi.waitFor(() => expect(ui.getState().locked).toBe(false))
      await new Promise(resolve => setTimeout(resolve, 800))
      expect(ui.getState()).toMatchObject({ draft: '侧栏关闭草稿', hasDraft: true, synchronized: false })
      expect(server.committed()).toBe(0)
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('初始内容')
      await ui.select(nodeId)
      await ui.save(nodeId, '侧栏关闭草稿')
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('侧栏关闭草稿')
    } finally { context.dispose() }
  })

  it('does not replay a pending autosave after disconnect or reconnect', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      await ui.select(nodeId)
      ui.change(nodeId, '断线前草稿')
      server.disconnect('1')
      await vi.waitFor(() => expect(ui.getState()).toMatchObject({ connected: false, hasDraft: true, canDraft: false }))
      await ui.retry()
      await new Promise(resolve => setTimeout(resolve, 800))
      expect(server.committed()).toBe(0)
      expect(ui.getState()).toMatchObject({ draft: '断线前草稿', hasDraft: true, locked: false, synchronized: false })
      await ui.select(nodeId)
      await ui.save(nodeId, '断线前草稿')
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('断线前草稿')
    } finally { context.dispose() }
  })

  it('runs Agent graph operations with the sidebar closed and checks the original session and peer locks', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    const peer = createCanvasContext(canvasId, undefined, server.connector('2'))
    context.setOwnership('active'); peer.setOwnership('active')
    try {
      await peer.initialize('read')
      const agent = createCanvasAgentAdapter(context)
      const run = (operation: Parameters<typeof agent.execute>[0], request: string, session = 'conversation-1') => agent.execute(operation, undefined, request, session)
      expect(await run({ action: 'canvas.read' }, 'read')).toMatchObject({ status: 'read', version: '8', consistency: 'confirmed' })
      expect(await run({ action: 'node.add', expectedVersion: '8', node: { type: 'text', changes: { text: '新节点', title: '测试节点' } } }, 'foreign', 'conversation-2')).toMatchObject({ status: 'rejected' })
      expect(server.committed()).toBe(0)
      const created = await run({ action: 'node.add', expectedVersion: '8', node: { type: 'text', changes: { text: '新节点', title: '测试节点' } } }, 'create')
      expect(created).toMatchObject({ status: 'saved', version: '9', unchanged: false })
      if (created.status !== 'saved') throw new Error('new node was not saved')
      const newId = created.affectedNodeIds[0]
      expect(server.snapshot('1').graph.nodes.find(item => item.id === newId)?.data).toMatchObject({ value: '新节点', title: '测试节点' })
      const connected = await run({ action: 'edge.add', expectedVersion: '9', connection: { sourceNodeId: newId, targetNodeId: 'other' } }, 'connect')
      expect(connected).toMatchObject({ status: 'saved', version: '10' })
      if (connected.status !== 'saved') throw new Error('edge was not saved')
      expect(connected.affectedEdgeIds).toHaveLength(1)
      const edgeId = connected.affectedEdgeIds![0]
      expect(await run({ action: 'edge.reorder', expectedVersion: '10', targetNodeId: 'other', edgeIds: [edgeId] }, 'reorder')).toMatchObject({ status: 'saved', version: '10', unchanged: true })
      expect(await run({ action: 'canvas.layout', expectedVersion: '10', nodeIds: [newId, 'other'], mode: 'vertical' }, 'layout')).toMatchObject({ status: 'saved', version: '11' })
      await peer.collaboration!.view.select(newId)
      const locked = await run({ action: 'node.delete', expectedVersion: '11', nodeIds: [newId] }, 'delete-locked')
      expect(locked).toMatchObject({ status: 'rejected', error: { code: 'NODE_BUSY' } })
      await peer.collaboration!.view.release(newId)
      expect(await run({ action: 'edge.delete', expectedVersion: '11', edgeIds: [edgeId] }, 'edge-delete')).toMatchObject({ status: 'saved', version: '12' })
      expect(await run({ action: 'node.delete', expectedVersion: '12', nodeIds: [newId] }, 'delete')).toMatchObject({ status: 'saved', version: '13' })
      expect(server.snapshot('1').graph.nodes.some(item => item.id === newId)).toBe(false)
      expect(server.committed()).toBe(5)
    } finally { context.dispose(); peer.dispose() }
  })

  it('lets the collaborator and Agent share a selected media lease without releasing it', async () => {
    const server = createServer(); server.seedImage()
    const owner = createCanvasContext(canvasId, undefined, server.connector('1'))
    const collaborator = createCanvasContext(canvasId, undefined, server.connector('2'))
    owner.setOwnership('active'); collaborator.setOwnership('active')
    try {
      await owner.initialize('read'); await collaborator.initialize('read')
      const view = collaborator.collaboration!.view
      await view.select('media')
      const agent = createCanvasAgentAdapter(collaborator)
      const run = (operation: Parameters<typeof agent.execute>[0], id: string) => agent.execute(operation, undefined, id, 'conversation-1')
      expect(await run({ action: 'canvas.read' }, 'read')).toMatchObject({ status: 'read', version: '8' })
      expect(await run({ action: 'node.update', expectedVersion: '8', nodeId: 'media', changes: { prompt: '协作者的 Agent' } }, 'edit'))
        .toMatchObject({ status: 'saved', version: '9' })
      expect(server.lastRequest()).toMatchObject({ lockMode: 'ATOMIC_EPHEMERAL', lockTokens: [{ nodeId: 'media' }] })
      expect(view.getState()).toMatchObject({ selectedId: 'media', locked: true })
      expect(server.lockOwner('media')).toBe('2')
      await vi.waitFor(() => expect(owner.store.getState().nodes.find(node => node.id === 'media')?.data.params).toMatchObject({ prompt: '协作者的 Agent' }))
      expect(await run({ action: 'node.add', expectedVersion: '9', node: { type: 'text', changes: { text: '新节点' } } }, 'new'))
        .toMatchObject({ status: 'saved', version: '10' })
      expect(server.lastRequest()?.lockTokens).toEqual([])
      expect(view.getState()).toMatchObject({ selectedId: 'media', locked: true })
    } finally { owner.dispose(); collaborator.dispose() }
  })

  it('shares a selected text lease for an Agent edit and still rejects an unsaved draft', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('2'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const view = context.collaboration!.view
      await view.select(nodeId)
      const agent = createCanvasAgentAdapter(context)
      const run = (operation: Parameters<typeof agent.execute>[0], id: string) => agent.execute(operation, undefined, id, 'conversation-1')
      await run({ action: 'canvas.read', nodeIds: [nodeId] }, 'read')
      expect(await run({ action: 'node.update', expectedVersion: '8', nodeId, changes: { text: 'Agent 更新' } }, 'edit'))
        .toMatchObject({ status: 'saved', version: '9' })
      expect(server.lastRequest()).toMatchObject({ lockTokens: [{ nodeId }] })
      expect(view.getState()).toMatchObject({ selectedId: nodeId, locked: true })
      view.change(nodeId, '尚未保存')
      expect(await run({ action: 'node.update', expectedVersion: '9', nodeId, changes: { text: '不能覆盖' } }, 'draft'))
        .toMatchObject({ status: 'rejected', error: { code: 'EDITOR_BUSY' } })
      expect(server.committed()).toBe(1)
    } finally { context.dispose() }
  })

  it('keeps a selected lease when a multi-node Agent operation encounters a peer lock', async () => {
    const server = createServer(); server.seedImage()
    const collaborator = createCanvasContext(canvasId, undefined, server.connector('2'))
    const owner = createCanvasContext(canvasId, undefined, server.connector('1'))
    collaborator.setOwnership('active'); owner.setOwnership('active')
    try {
      await collaborator.initialize('read'); await owner.initialize('read')
      await collaborator.collaboration!.view.select('media')
      await owner.collaboration!.view.select('other')
      const agent = createCanvasAgentAdapter(collaborator)
      const run = (operation: Parameters<typeof agent.execute>[0], id: string) => agent.execute(operation, undefined, id, 'conversation-1')
      await run({ action: 'canvas.read' }, 'read')
      const layout = { action: 'canvas.layout' as const, expectedVersion: '8', nodeIds: ['media', 'other'], mode: 'vertical' as const }
      expect(await run(layout, 'locked')).toMatchObject({ status: 'rejected', error: { code: 'NODE_BUSY' } })
      expect(server.committed()).toBe(0)
      expect(server.lockOwner('media')).toBe('2')
      await owner.collaboration!.view.release('other')
      expect(await run(layout, 'unlocked')).toMatchObject({ status: 'saved', version: '9' })
      expect(server.lastRequest()?.lockTokens).toMatchObject([{ nodeId: 'media' }])
      expect(collaborator.collaboration!.view.getState()).toMatchObject({ selectedId: 'media', locked: true })
      expect(server.lockOwner('media')).toBe('2')
      expect(server.lockOwner('other')).toBeUndefined()
    } finally { collaborator.dispose(); owner.dispose() }
  })

  it('clears the selected lease after the Agent deletes that node', async () => {
    const server = createServer(); server.seedImage()
    const context = createCanvasContext(canvasId, undefined, server.connector('2'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const view = context.collaboration!.view
      await view.select('media')
      const agent = createCanvasAgentAdapter(context)
      await agent.execute({ action: 'canvas.read', nodeIds: ['media'] }, undefined, 'read', 'conversation-1')
      expect(await agent.execute({ action: 'node.delete', expectedVersion: '8', nodeIds: ['media'] }, undefined, 'delete', 'conversation-1'))
        .toMatchObject({ status: 'saved', version: '9' })
      expect(server.lastRequest()?.lockTokens).toMatchObject([{ nodeId: 'media' }])
      expect(server.lockOwner('media')).toBeUndefined()
      expect(view.getState()).toMatchObject({ selectedId: undefined, locked: false })
    } finally { context.dispose() }
  })

  it('configures collaborative media through the resident Agent with a confirmed read', async () => {
    const model = { model_name: 'fixture', parameters: {
      gen_count: { default: 1, choices: [{ value: 1, label: '1' }] },
      quality: { default: 'high', choices: [{ value: 'high', label: '高' }, { value: 'low', label: '低' }] },
    }, senoir_parameters: {} }
    const mode = { name: 'fixture', models: { fixture: model } }
    legacy.models.mockResolvedValue({ code: 'SUCCESS', data: [{ config: JSON.stringify({ text: { fixture: model }, image: { text_to_image: mode } }) }] })
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      const agent = createCanvasAgentAdapter(context)
      const run = (operation: Parameters<typeof agent.execute>[0], id: string) => agent.execute(operation, undefined, id, 'conversation-1')
      expect(await run({ action: 'canvas.read' }, 'read')).toMatchObject({ status: 'read', version: '8' })
      const created = await run({ action: 'node.add', expectedVersion: '8', node: { type: 'image', changes: { prompt: '初始提示' } } }, 'image')
      expect(created).toMatchObject({ status: 'saved', version: '9' })
      if (created.status !== 'saved') throw new Error('image was not saved')
      const imageId = created.affectedNodeIds[0]
      const edited = await run({ action: 'node.update', expectedVersion: '9', nodeId: imageId, changes: { prompt: '修改提示' } }, 'image-update')
      expect(edited).toMatchObject({ status: 'saved', version: '10' })
      const configured = await run({ action: 'node.configure', expectedVersion: '10', nodeId: imageId, configuration: { params: { quality: 'low' } } }, 'image-configure')
      expect(configured).toMatchObject({ status: 'saved', version: '11' })
      expect(server.snapshot('1').graph.nodes.find(item => item.id === imageId)?.data.params).toMatchObject({ prompt: '修改提示', quality: 'low' })
    } finally { context.dispose() }
  })

  it('preflights and adds an existing text asset using the confirmed session version', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      const agent = createCanvasAgentAdapter(context)
      expect(await agent.execute({ action: 'canvas.read' }, undefined, 'read', 'conversation-1')).toMatchObject({ status: 'read', version: '8' })
      expect(await agent.execute({ action: 'asset.preflight', expectedVersion: '8' }, undefined, 'preflight', 'conversation-1')).toMatchObject({ status: 'asset_ready', version: '8' })
      const result = await agent.execute({ action: 'asset.add', expectedVersion: '8', asset: { mediaType: 'text', text: '原会话素材', title: '素材' } }, undefined, 'asset', 'conversation-1')
      expect(result).toMatchObject({ status: 'saved', version: '9' })
      if (result.status !== 'saved') throw new Error('asset was not saved')
      expect(server.snapshot('1').graph.nodes.find(item => item.id === result.affectedNodeIds[0])?.data).toMatchObject({ title: '素材', value: '原会话素材' })
    } finally { context.dispose() }
  })

  it('allows the resident service to read and edit without attaching a view', async () => {
    const server = createServer()
    const service = createCanvasServiceRuntime(server.connector('1'))
    try {
      const info = await service.ensureContext({ canvasId, capability: 'read' })
      const read = await service.execute({ canvasId, expectedContextId: info.contextId, sessionId: 'conversation-1', requestId: 'service-read', operation: { action: 'canvas.read', nodeIds: [nodeId] } })
      expect(read).toMatchObject({ status: 'read', version: '8', consistency: 'confirmed', nodes: [{ id: nodeId, text: '初始内容' }] })
      const wrongSession = await service.execute({ canvasId, expectedContextId: info.contextId, sessionId: 'conversation-2', requestId: 'service-wrong-session', operation: { action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '错误对话' } } })
      expect(wrongSession).toMatchObject({ status: 'rejected' })
      expect(server.committed()).toBe(0)
      const saved = await service.execute({ canvasId, expectedContextId: info.contextId, sessionId: 'conversation-1', requestId: 'service-write', operation: { action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '侧栏关闭' } } })
      expect(saved).toMatchObject({ status: 'saved', version: '9' })
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('侧栏关闭')
      expect(server.committed()).toBe(1)
    } finally { service.dispose() }
  })

  it('reads, honors another user’s lock, rejects stale input and synchronizes a text edit', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const agent = createCanvasAgentAdapter(first)
      expect(first.store.getState().nodes.some(node => node.selected)).toBe(false)
      expect(first.store.getState().edges.some(edge => edge.selected)).toBe(false)
      first.store.setState({ nodes: first.store.getState().nodes.map(node => ({ ...node, selected: node.id === 'other' })) })
      const read = await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'read-1', 'conversation-1')
      expect(read).toMatchObject({ status: 'read', version: '8', consistency: 'confirmed', nodes: [{ id: nodeId, text: '初始内容' }] })
      const ui = second.collaboration!.view
      await ui.select(nodeId)
      expect(ui.getState()).toMatchObject({ selectedId: nodeId, locked: true, connected: true, synchronized: true, actorUserId: '2', isOwner: false, people: { userCount: 2 } })
      expect(ui.getState().occupancy.get(nodeId)).toEqual({ userId: '2', displayName: '成员2', owned: true })
      const observer = first.collaboration!.view
      expect(observer.getState().occupancy.get(nodeId)).toEqual({ userId: '2', displayName: '成员2', owned: false })
      const blocked = await agent.execute({ action: 'node.update', expectedVersion: '8', nodeId, changes: { text: 'Agent 写入' } }, undefined, 'write-blocked', 'conversation-1')
      expect(blocked).toMatchObject({ status: 'rejected', error: { code: 'NODE_BUSY' } })
      expect(server.committed()).toBe(0)

      ui.change(nodeId, '用户写入')
      expect(ui.getState().synchronized).toBe(false)
      expect(observer.getState().synchronized).toBe(true)
      await ui.save(nodeId, '用户写入')
      expect(ui.getState().synchronized).toBe(true)
      await ui.release(nodeId)
      expect(observer.getState().occupancy.size).toBe(0)
      await vi.waitFor(() => expect(first.store.getState().versionNumber).toBe('9'))
      expect(first.store.getState().nodes.filter(node => node.selected).map(node => node.id)).toEqual(['other'])
      expect(server.snapshot('1').graph.virtualNodes?.[0].selected).toBe(true)
      const stale = await agent.execute({ action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '旧版本' } }, undefined, 'write-stale', 'conversation-1')
      expect(stale).toMatchObject({ status: 'rejected', error: { code: 'VERSION_CONFLICT' } })
      const current = await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'read-2', 'conversation-1')
      expect(current).toMatchObject({ status: 'read', version: '9', nodes: [{ id: nodeId, text: '用户写入' }] })
      const saving: boolean[] = []
      const unsubscribe = observer.subscribe(() => {
        if (observer.getState().saving) saving.push(observer.getState().synchronized)
      })
      const saved = await agent.execute({ action: 'node.update', expectedVersion: '9', nodeId, changes: { text: 'Agent 写入' } }, undefined, 'write-2', 'conversation-1')
      unsubscribe()
      expect(saving.length).toBeGreaterThan(0)
      expect(saving).not.toContain(true)
      expect(observer.getState().synchronized).toBe(true)
      expect(saved).toMatchObject({ status: 'saved', version: '10', affectedNodeIds: [nodeId] })
      await vi.waitFor(() => expect(second.store.getState().nodes.find(node => node.id === nodeId)?.data.value).toBe('Agent 写入'))
      expect(server.snapshot('1').graph).toMatchObject({ virtualNodes: [{ id: 'virtual-1' }], virtualEdges: [{ id: 'virtual-edge-1' }] })
      expect(server.snapshot('1').graph.nodes[0].data.extra).toBe('keep')
      expect(server.committed()).toBe(2)
      expect(legacy.graph).not.toHaveBeenCalled(); expect(legacy.update).not.toHaveBeenCalled()
    } finally { first.dispose(); second.dispose() }
  })

  it('preserves an unsaved user draft across disconnect and blocks an Agent edit', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      await ui.select(nodeId)
      ui.change(nodeId, '本地未保存草稿')
      const agent = createCanvasAgentAdapter(context)
      const read = await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'draft-read', 'conversation-1')
      expect(read).toMatchObject({ status: 'read', nodes: [{ id: nodeId, text: '初始内容' }] })
      const blocked = await agent.execute({ action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '覆盖草稿' } }, undefined, 'draft-write', 'conversation-1')
      expect(blocked).toMatchObject({ status: 'rejected', error: { code: 'EDITOR_BUSY' } })
      expect(server.committed()).toBe(0)
      await ui.retry()
      expect(ui.getState()).toMatchObject({ draft: '本地未保存草稿', locked: true })
      server.disconnect('1')
      await vi.waitFor(() => expect(ui.getState().status).toBe('offline'))
      expect(ui.getState()).toMatchObject({ draft: '本地未保存草稿', locked: false, connected: false, synchronized: false, occupancy: new Map(), people: { items: [] } })
      await ui.retry()
      expect(ui.getState()).toMatchObject({ draft: '本地未保存草稿', connected: true, synchronized: false })
      await ui.select(nodeId)
      await ui.save(nodeId, '本地未保存草稿')
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('本地未保存草稿')
      expect(server.committed()).toBe(1)
    } finally { context.dispose() }
  })

  it('can save the observed text when a remote edit changes an unrelated node', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const agent = createCanvasAgentAdapter(first)
      const otherAgent = createCanvasAgentAdapter(second)
      expect(await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'before-other', 'conversation-1')).toMatchObject({ status: 'read', version: '8' })
      expect(await otherAgent.execute({ action: 'canvas.read', nodeIds: ['other'] }, undefined, 'read-other', 'conversation-2')).toMatchObject({ status: 'read', version: '8' })
      const remote = await otherAgent.execute({ action: 'node.update', expectedVersion: '8', nodeId: 'other', changes: { text: '远端更新' } }, undefined, 'write-other', 'conversation-2')
      expect(remote).toMatchObject({ status: 'saved', version: '9' })
      await vi.waitFor(() => expect(first.store.getState().versionNumber).toBe('9'))
      const saved = await agent.execute({ action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '本地更新' } }, undefined, 'write-original', 'conversation-1')
      expect(saved).toMatchObject({ status: 'saved', version: '10' })
      expect(server.snapshot('1').graph.nodes.map(node => node.data.value)).toEqual(['本地更新', '远端更新'])
      expect(server.committed()).toBe(2)
    } finally { first.dispose(); second.dispose() }
  })

  it('does not grant a fresh read of an independently changed node after saving another node', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const agent = createCanvasAgentAdapter(first)
      const remote = createCanvasAgentAdapter(second)
      expect(await agent.execute({ action: 'canvas.read', nodeIds: [nodeId, 'other'] }, undefined, 'read-two', 'conversation-1')).toMatchObject({ status: 'read', version: '8' })
      expect(await remote.execute({ action: 'canvas.read', nodeIds: ['other'] }, undefined, 'remote-read', 'conversation-2')).toMatchObject({ status: 'read', version: '8' })
      expect(await remote.execute({ action: 'node.update', expectedVersion: '8', nodeId: 'other', changes: { text: '远端改 B' } }, undefined, 'remote-write', 'conversation-2')).toMatchObject({ status: 'saved', version: '9' })
      await vi.waitFor(() => expect(first.store.getState().versionNumber).toBe('9'))
      expect(await agent.execute({ action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '本端改 A' } }, undefined, 'write-a', 'conversation-1')).toMatchObject({ status: 'saved', version: '10' })
      const overwrite = await agent.execute({ action: 'node.update', expectedVersion: '10', nodeId: 'other', changes: { text: '根据过期 B 覆盖' } }, undefined, 'write-b', 'conversation-1')
      expect(overwrite).toMatchObject({ status: 'rejected', error: { code: 'VERSION_CONFLICT' } })
      expect(server.snapshot('1').graph.nodes.map(node => node.data.value)).toEqual(['本端改 A', '远端改 B'])
      expect(server.committed()).toBe(2)
      expect(await agent.execute({ action: 'canvas.read', nodeIds: ['other'] }, undefined, 'read-b-again', 'conversation-1')).toMatchObject({ status: 'read', version: '10', nodes: [{ id: 'other', text: '远端改 B' }] })
      expect(await agent.execute({ action: 'node.update', expectedVersion: '10', nodeId: 'other', changes: { text: '重读后修改 B' } }, undefined, 'write-b-after-read', 'conversation-1')).toMatchObject({ status: 'saved', version: '11' })
      expect(server.committed()).toBe(3)
    } finally { first.dispose(); second.dispose() }
  })

  it('cancels an unreceived command on recovery and preserves the user draft for a fresh save', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      await ui.select(nodeId)
      ui.change(nodeId, '断线时的草稿')
      server.dropBeforeAcceptance()
      await expect(ui.save(nodeId, '断线时的草稿')).rejects.toMatchObject({ code: 'SUBMISSION_UNKNOWN' })
      expect(server.committed()).toBe(0)
      expect(ui.getState()).toMatchObject({ draft: '断线时的草稿', locked: false, synchronized: false })
      await ui.retry()
      expect(server.cancellations()).toHaveLength(1)
      await expect(server.redeliver('1')).rejects.toMatchObject({ code: 'COMMAND_CANCELLED' })
      expect(ui.getState()).toMatchObject({ draft: '断线时的草稿', canEdit: true, locked: false })
      await ui.select(nodeId)
      await ui.save(nodeId, '断线时的草稿')
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('断线时的草稿')
      expect(server.committed()).toBe(1)
    } finally { context.dispose() }
  })

  it('preserves an already committed result when a not-found query races with cancellation', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const agent = createCanvasAgentAdapter(context)
      await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'race-read', 'conversation-1')
      server.dropReply()
      const result = await agent.execute({ action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '已经提交' } }, undefined, 'race-write', 'conversation-1')
      expect(result.status).toBe('submission_unknown')
      expect(context.collaboration!.view.getState().synchronized).toBe(false)
      server.staleResult()
      await context.collaboration!.view.retry()
      expect(context.collaboration!.view.getState().synchronized).toBe(true)
      expect(server.cancellations()).toHaveLength(1)
      expect(server.committed()).toBe(1)
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('已经提交')
      const read = await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'race-read-again', 'conversation-1')
      expect(read).toMatchObject({ status: 'read', version: '9', nodes: [{ id: nodeId, text: '已经提交' }] })
    } finally { context.dispose() }
  })

  it('does not submit the same command twice when the acknowledgement is lost', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const agent = createCanvasAgentAdapter(context)
      await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'unknown-read', 'conversation-1')
      server.dropReply()
      const result = await agent.execute({ action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '一次写入' } }, undefined, 'unknown-write', 'conversation-1')
      expect(result.status).toBe('submission_unknown')
      expect(server.committed()).toBe(1)
      expect(server.snapshot('1').graph.nodes[0].data.value).toBe('一次写入')
      await context.collaboration!.view.retry()
      expect(server.committed()).toBe(1)
    } finally { context.dispose() }
  })

  it('checks both edge endpoints in the same transaction without changing their revisions', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const graph = first.collaboration!.view.graph!
      const other = second.collaboration!.view
      const connect = () => graph.apply({ type: 'connect', source: nodeId, target: 'other' })
      await other.select('other')
      await expect(connect()).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      await other.release('other')
      await connect()
      const edge = server.snapshot('1').graph.edges[0]
      await other.select(nodeId)
      const unlink = () => graph.apply({ type: 'delete', ids: [], edgeIds: [edge.id] })
      await expect(unlink()).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      await expect(graph.apply({ type: 'delete', ids: ['other'], edgeIds: [] })).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      expect(server.snapshot('1').graph.edges).toHaveLength(1)
      await other.release(nodeId)
      await unlink()
      expect(server.snapshot('1').graph.edges).toHaveLength(0)
      expect(server.snapshot('1').nodeRevisions).toMatchObject({ [nodeId]: '5', other: '1' })
      expect(server.committed()).toBe(2)
    } finally { first.dispose(); second.dispose() }
  })

  it('cancels a drag when its view is retired and accepts a quick drop before lock acquisition', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      const abandoned = ui.graph!.begin([nodeId])
      await abandoned.ready
      context.collaboration!.releaseView()
      const move = { type: 'move' as const, positions: [{ id: nodeId, x: 9, y: 8 }] }
      await expect(abandoned.finish(move)).rejects.toBeDefined()
      await vi.waitFor(() => expect(ui.getState()).toMatchObject({ locked: false, canEdit: true }))
      expect(server.committed()).toBe(0)
      await ui.graph!.begin([nodeId]).finish(move)
      expect(server.committed()).toBe(1)
    } finally { context.dispose() }
  })

  it('holds a node lease through a move and preserves the text read by the host', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const agent = createCanvasAgentAdapter(first)
      expect(await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'before-move', 'conversation-1'))
        .toMatchObject({ status: 'read', version: '8', nodes: [{ id: nodeId, text: '初始内容' }] })
      const gesture = first.collaboration!.view.graph!.begin([nodeId])
      await gesture.ready
      expect(second.collaboration!.view.getState().occupancy.get(nodeId)).toMatchObject({ userId: '1', owned: false })
      expect(await gesture.finish({ type: 'move', positions: [{ id: nodeId, x: 30, y: 40 }] })).toEqual([])
      expect(server.lastRequest()).toMatchObject({ lockMode: 'PREHELD', operations: [{ type: 'patchNode', nodeId, nodeRevision: '5', patch: { position: { x: 30, y: 40 } } }] })
      expect(server.snapshot('1').graph.nodes[0]).toMatchObject({ position: { x: 30, y: 40 }, data: { value: '初始内容', extra: 'keep' } })
      await vi.waitFor(() => expect(second.store.getState().nodes.find(node => node.id === nodeId)?.position).toEqual({ x: 30, y: 40 }))
      await vi.waitFor(() => expect(second.collaboration!.view.getState().occupancy.has(nodeId)).toBe(false))
      const stale = await agent.execute({ action: 'node.update', expectedVersion: '8', nodeId, changes: { text: '旧版' } }, undefined, 'after-move-stale', 'conversation-1')
      expect(stale).toMatchObject({ status: 'rejected', error: { code: 'VERSION_CONFLICT' } })
      expect(server.snapshot('1').graph.virtualEdges).toMatchObject([{ id: 'virtual-edge-1' }])
    } finally { first.dispose(); second.dispose() }
  })

  it('commits duplicate, resize, connection and deletion as atomic graph changes', async () => {
    const server = createServer()
    server.removeNodeExtension()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const actions = context.collaboration!.view.graph!
      const [duplicate] = await actions.apply({ type: 'duplicate', ids: [nodeId], offset: { x: 80, y: 80 } })
      expect(duplicate).toBeTruthy()
      expect(server.lastRequest()).toMatchObject({ lockMode: 'ATOMIC_EPHEMERAL', operations: [{ type: 'createNode', copyFrom: { nodeId, nodeRevision: '5' } }] })
      expect(server.snapshot('1').graph.nodes.find(node => node.id === duplicate)).toMatchObject({ position: { x: 80, y: 80 }, data: { value: '初始内容' } })
      await actions.apply({ type: 'resize', id: duplicate, x: 80, y: 80, width: 560, height: 440 })
      expect(server.snapshot('1').graph.nodes.find(node => node.id === duplicate)).toMatchObject({ width: 560, height: 440 })
      await actions.apply({ type: 'connect', source: duplicate, target: 'other' })
      const edge = server.snapshot('1').graph.edges.find(item => item.source === duplicate && item.target === 'other')
      expect(edge).toBeDefined()
      await actions.apply({ type: 'delete', ids: [duplicate], edgeIds: [] })
      expect(server.snapshot('1').graph.nodes.some(node => node.id === duplicate)).toBe(false)
      expect(server.snapshot('1').graph.edges.some(item => item.id === edge!.id)).toBe(false)
      expect(server.snapshot('1').graph.nodes[0]).toMatchObject({ id: nodeId, position: { x: 0, y: 0 }, data: { value: '初始内容' } })
      expect(server.snapshot('1').graph.virtualEdges).toMatchObject([{ id: 'virtual-edge-1' }])
      expect(server.committed()).toBe(4)
      expect(legacy.update).not.toHaveBeenCalled()
    } finally { context.dispose() }
  })

  it('rejects graph edits for read-only users, another user’s lease and disconnected gestures', async () => {
    const server = createServer(['3'])
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    const reader = createCanvasContext(canvasId, undefined, server.connector('3'))
    first.setOwnership('active'); second.setOwnership('active'); reader.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read'); await reader.initialize('read')
      await expect(reader.collaboration!.view.graph!.apply({ type: 'delete', ids: [nodeId], edgeIds: [] })).rejects.toBeDefined()
      await second.collaboration!.view.select(nodeId)
      const blocked = first.collaboration!.view.graph!.begin([nodeId])
      await expect(blocked.ready).rejects.toBeDefined()
      expect(server.committed()).toBe(0)
      await second.collaboration!.view.release(nodeId)
      const interrupted = first.collaboration!.view.graph!.begin([nodeId])
      await interrupted.ready
      server.disconnect('1')
      await expect(interrupted.finish({ type: 'move', positions: [{ id: nodeId, x: 1, y: 2 }] })).rejects.toBeDefined()
      expect(server.snapshot('1').graph.nodes[0]).toMatchObject({ position: { x: 0, y: 0 }, data: { value: '初始内容' } })
      expect(server.committed()).toBe(0)
    } finally { first.dispose(); second.dispose(); reader.dispose() }
  })

  it('saves a text draft before a graph operation and keeps the existing text lease', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      await ui.select(nodeId)
      ui.change(nodeId, '未提交的文本')
      const move = ui.graph!.begin([nodeId])
      await move.ready
      await move.finish({ type: 'move', positions: [{ id: nodeId, x: 20, y: 25 }] })
      expect(ui.getState()).toMatchObject({ selectedId: nodeId, locked: true, hasDraft: false })
      expect(server.snapshot('1').graph.nodes[0]).toMatchObject({ position: { x: 20, y: 25 }, data: { value: '未提交的文本' } })
      expect(server.committed()).toBe(2)
      await ui.release(nodeId)
      const agent = createCanvasAgentAdapter(context)
      expect(await agent.execute({ action: 'canvas.read', nodeIds: [nodeId] }, undefined, 'after-graph-read', 'conversation-1'))
        .toMatchObject({ status: 'read', version: '10', nodes: [{ id: nodeId, text: '未提交的文本' }] })
    } finally { context.dispose() }
  })

  it('recovers a graph command whose receipt was lost without replaying it', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      server.dropReply()
      await expect(ui.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 70, y: 80 }] }))
        .rejects.toMatchObject({ code: 'SUBMISSION_UNKNOWN' })
      expect(server.committed()).toBe(1)
      expect(ui.getState().synchronized).toBe(false)
      await ui.retry()
      expect(ui.getState().synchronized).toBe(true)
      expect(server.committed()).toBe(1)
      expect(server.snapshot('1').graph.nodes[0]).toMatchObject({ position: { x: 70, y: 80 }, data: { value: '初始内容' } })
    } finally { context.dispose() }
  })

  it('rejects an operation planned against a graph version changed by the other actor', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const firstGraph = first.collaboration!.view.graph!
      const version = firstGraph.version()
      await second.collaboration!.view.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 60, y: 90 }] })
      await vi.waitFor(() => expect(firstGraph.version()).not.toBe(version))
      await expect(firstGraph.apply({ type: 'duplicate', ids: [nodeId], offset: { x: 10, y: 10 } }, version))
        .rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
      expect(server.committed()).toBe(1)
      expect(server.snapshot('1').graph.nodes).toHaveLength(2)
      expect(server.snapshot('1').graph.nodes[0].position).toEqual({ x: 60, y: 90 })
    } finally { first.dispose(); second.dispose() }
  })

  it('restores deleted native and virtual node connections through the original server receipt', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const ui = first.collaboration!.view, before = server.snapshot('1')
      await ui.graph!.apply({ type: 'delete', ids: [nodeId], edgeIds: [] })
      expect(second.store.getState().nodes.some(n => n.id === nodeId)).toBe(false)
      const deletion = server.lastRequest()!.commandId
      await ui.history!.apply('undo')
      expect(server.lastRequest()!.operations).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'restoreNode', nodeId, deleteCommandId: deletion }),
        expect.objectContaining({ type: 'restoreEdge', edgeId: 'virtual-edge-1', deleteCommandId: deletion }),
      ]))
      expect(server.snapshot('1').graph.virtualEdges).toEqual(before.graph.virtualEdges)
      expect(second.store.getState().nodes.find(n => n.id === nodeId)?.data.value).toBe('初始内容')
      await ui.history!.apply('redo')
      expect(second.store.getState().nodes.some(n => n.id === nodeId)).toBe(false)
      expect(server.snapshot('1').graph.virtualEdges).toHaveLength(0)
      expect(server.committed()).toBe(3)
    } finally { first.dispose(); second.dispose() }
  })

  it('keeps actor histories separate and refuses to undo a peer edit to the same node', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const one = first.collaboration!.view, two = second.collaboration!.view
      await one.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 25, y: 50 }] })
      expect(one.history!.available('undo')).toBe(true)
      expect(two.history!.available('undo')).toBe(false)
      await two.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 70, y: 90 }] })
      await expect(one.history!.apply('undo')).rejects.toMatchObject({ code: 'HISTORY_CONFLICT' })
      expect(server.committed()).toBe(2)
      expect(server.snapshot('1').graph.nodes.find(n => n.id === nodeId)?.position).toEqual({ x: 70, y: 90 })
      await two.history!.apply('undo')
      expect(server.snapshot('1').graph.nodes.find(n => n.id === nodeId)?.position).toEqual({ x: 25, y: 50 })
      await one.history!.apply('undo')
      expect(server.snapshot('1').graph.nodes.find(n => n.id === nodeId)?.position).toEqual({ x: 0, y: 0 })
    } finally { first.dispose(); second.dispose() }
  })

  it('does not put host Agent writes on the user undo stack', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view, agent = createCanvasAgentAdapter(context)
      await agent.execute({ action: 'canvas.read', nodeIds: ['other'] }, undefined, 'history-read', 'conversation-1')
      expect(await agent.execute({ action: 'node.update', expectedVersion: '8', nodeId: 'other', changes: { text: '宿主保留' } }, undefined, 'history-write', 'conversation-1')).toMatchObject({ status: 'saved' })
      expect(ui.history!.available('undo')).toBe(false)
      await ui.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 50, y: 60 }] })
      await ui.history!.apply('undo')
      expect(server.snapshot('1').graph.nodes.find(n => n.id === 'other')?.data.value).toBe('宿主保留')
      expect(server.snapshot('1').graph.nodes.find(n => n.id === nodeId)?.position).toEqual({ x: 0, y: 0 })
      expect(ui.history!.available('undo')).toBe(false)
    } finally { context.dispose() }
  })

  it('blocks history on a peer lease and keeps the original entry for retry', async () => {
    const server = createServer()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const second = createCanvasContext(canvasId, undefined, server.connector('2'))
    first.setOwnership('active'); second.setOwnership('active')
    try {
      await first.initialize('read'); await second.initialize('read')
      const one = first.collaboration!.view, two = second.collaboration!.view
      await one.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 25, y: 50 }] })
      await two.select(nodeId)
      await expect(one.history!.apply('undo')).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      expect(one.history!.available('undo')).toBe(true)
      expect(server.committed()).toBe(1)
      await two.release(nodeId); await one.history!.apply('undo')
      expect(server.snapshot('1').graph.nodes.find(n => n.id === nodeId)?.position).toEqual({ x: 0, y: 0 })
    } finally { first.dispose(); second.dispose() }
  })

  it('records recovered user commands once and advances unknown undo only after confirmation', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      server.dropReply()
      await expect(ui.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 25, y: 50 }] })).rejects.toMatchObject({ code: 'SUBMISSION_UNKNOWN' })
      expect(ui.history!.available('undo')).toBe(false)
      await ui.retry(); expect(ui.history!.available('undo')).toBe(true)
      expect(server.committed()).toBe(1)
      server.dropReply()
      await expect(ui.history!.apply('undo')).rejects.toMatchObject({ code: 'SUBMISSION_UNKNOWN' })
      expect(ui.history!.available('redo')).toBe(false)
      await ui.retry()
      expect(ui.history!.available('undo')).toBe(false); expect(ui.history!.available('redo')).toBe(true)
      expect(server.committed()).toBe(2)
      await ui.history!.apply('redo')
      expect(server.snapshot('1').graph.nodes.find(n => n.id === nodeId)?.position).toEqual({ x: 25, y: 50 })
      expect(server.committed()).toBe(3)
    } finally { context.dispose() }
  })

  it('does not create an undo entry for a cancelled command and preserves confirmed history over reconnect', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      server.dropBeforeAcceptance()
      await expect(ui.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 25, y: 50 }] })).rejects.toMatchObject({ code: 'SUBMISSION_UNKNOWN' })
      await ui.retry(); expect(ui.history!.available('undo')).toBe(false)
      expect(server.committed()).toBe(0)
      await ui.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 25, y: 50 }] })
      server.disconnect('1'); expect(ui.history!.available('undo')).toBe(false)
      await expect(ui.history!.apply('undo')).rejects.toMatchObject({ code: 'READ_ONLY' })
      await ui.retry(); expect(ui.history!.available('undo')).toBe(true)
      await ui.history!.apply('undo'); expect(server.committed()).toBe(2)
    } finally { context.dispose() }
  })

  it.each(['detach', 'disconnect', 'expire', 'version', 'draft'] as const)('invalidates an import grant after %s', async (reason) => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      const active = await ui.prepareImport!('8'); expect(active()).toBe(true)
      if (reason === 'detach') context.collaboration!.releaseView()
      if (reason === 'disconnect') server.disconnect('1')
      if (reason === 'expire') server.pulse(false)
      if (reason === 'version') await ui.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 7, y: 8 }] })
      if (reason === 'draft') { await ui.select(nodeId); ui.change(nodeId, '用户新草稿') }
      await vi.waitFor(() => expect(active()).toBe(false))
      expect(server.committed()).toBe(reason === 'version' ? 1 : 0)
    } finally { context.dispose() }
  })

  it('flushes a new user draft before undo and keeps the prior graph entry available', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      await ui.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 25, y: 50 }] })
      await ui.select(nodeId); ui.change(nodeId, '即将撤销的新草稿')
      await ui.history!.apply('undo')
      expect(server.snapshot('1').graph.nodes.find(n => n.id === nodeId)).toMatchObject({ position: { x: 25, y: 50 }, data: { value: '初始内容' } })
      expect(ui.getState().hasDraft).toBe(false)
      expect(ui.history!.available('undo')).toBe(true)
      await ui.history!.apply('undo')
      expect(server.snapshot('1').graph.nodes.find(n => n.id === nodeId)?.position).toEqual({ x: 0, y: 0 })
      expect(server.committed()).toBe(4)
    } finally { context.dispose() }
  })

  it('hides history for a detached view and refuses a late undo from that view', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const ui = context.collaboration!.view
      let detached = false
      const history = context.collaboration!.historyFor(() => { if (detached) throw new CollaborationError('READ_ONLY', '画布已关闭') })
      await ui.graph!.apply({ type: 'move', positions: [{ id: nodeId, x: 25, y: 50 }] })
      detached = true
      expect(history.available('undo')).toBe(false)
      await expect(history.apply('undo')).rejects.toMatchObject({ code: 'READ_ONLY' })
      expect(server.committed()).toBe(1)
    } finally { context.dispose() }
  })

  it('does not move the node if its lease expires before the command reaches the server', async () => {
    const server = createServer()
    const context = createCanvasContext(canvasId, undefined, server.connector('1'))
    context.setOwnership('active')
    try {
      await context.initialize('read')
      const gesture = context.collaboration!.view.graph!.begin([nodeId])
      await gesture.ready
      server.expireLease(nodeId)
      await expect(gesture.finish({ type: 'move', positions: [{ id: nodeId, x: 12, y: 13 }] }))
        .rejects.toMatchObject({ code: 'LOCK_NOT_OWNED' })
      expect(server.committed()).toBe(0)
      expect(server.snapshot('1').graph.nodes[0]).toMatchObject({ position: { x: 0, y: 0 }, data: { value: '初始内容' } })
    } finally { context.dispose() }
  })
})

function workflowFixture() {
  const server = createServer()
  server.permitGeneration()
  const taskId = '9007199254740998'
  let price = 5, status = 'RUNNING', billing = 'RESERVED', replies = 0
  let receipt: Record<string, string> | undefined
  let lose = false, missing = false
  const request = vi.fn(async (path: string, input?: object) => {
    if (path.endsWith('&quote=true')) return {
      original_points: price, discounted_points: price, discount_applied: false, can_submit: true,
      canvas_version: server.snapshot('1').collaborationVersion, pricing_version: 'p1', billing_account_id: '111',
    }
    if (path.includes('/commands/')) {
      expect(path).toContain(receipt!.commandId)
      if (missing) return { commandId: receipt!.commandId, status: path.endsWith('/cancel') ? 'CANCELLED' : 'NOT_FOUND', result: null }
      return { commandId: receipt!.commandId, status: 'COMMITTED', result: receipt }
    }
    if (path.includes('getTask')) return { taskId, actorUserId: '1', canvasId, accountId: '111', status, billingStatus: billing, dispatchStatus: 'SENT' }
    if (!path.endsWith('/workflow/invoke?canvasId=' + canvasId) || !input || !('commandId' in input)) throw new Error('unexpected request')
    expect(input).toMatchObject({ sessionId: 'session-1', maxPoints: 5, expectedCanvasVersion: '8', targetNodeIds: [nodeId], executeStrategy: 'single' })
    replies++
    receipt = { taskId, actorUserId: '1', accountId: '111', pricingVersion: 'p1', status: 'ACCEPTED', commandId: String(input.commandId) }
    if (lose || missing) throw new CollaborationError('TRANSPORT_UNAVAILABLE', 'timeout')
    return receipt
  })
  const connector = server.connector('1')
  const start = async () => {
    const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi(id) {
      return { ...connector.createCanvasApi(id), runs: storage => new CanvasRuns(id, '1', 'test', storage, request) }
    } })
    context.setOwnership('active')
    await context.initialize('read')
    return context
  }
  return { server, start, request, taskId, submissions: () => replies, loseReply: () => { lose = true }, drop: () => { missing = true },
    reprice: () => { price++ }, finish: () => { status = 'SUCCESS' }, settle: () => { billing = 'SETTLED' } }
}
const preflight = { action: 'node.preflight', nodeId, expectedVersion: '8' } as const
const submit = { action: 'node.run', nodeId, expectedVersion: '8', approvedGeneration: { images: 0, videos: 0, texts: 1 } } as const

it('shares the Agent reservation with a human and only delivers this task after settlement, with no sidebar', async () => {
  const f = workflowFixture(), client = await f.start(), peer = createCanvasContext(canvasId, undefined, f.server.connector('2'))
  peer.setOwnership('active')
  try {
    await peer.initialize('read')
    const agent = createCanvasAgentAdapter(client), ui = client.collaboration!.view.generation!
    const quote = await ui.quote([nodeId])
    expect(await agent.execute(preflight, undefined, 'old:preflight', 's')).toMatchObject({ status: 'preflight', quote: { points: 5, shared: true } })
    expect(await agent.execute(submit, undefined, 'old:run', 's')).toMatchObject({ status: 'submitted', taskId: f.taskId })
    await expect(ui.submit([nodeId], quote)).rejects.toMatchObject({ code: 'NODE_BUSY' })
    f.server.result(f.taskId, 'running', '初始内容')
    await ui.refresh()
    expect(client.getRun('old:run')?.phase).toBe('running')
    expect(peer.store.getState().nodes[0].data.taskInfo).toMatchObject({ taskId: f.taskId, status: 'running' })
    f.server.result(f.taskId, 'success', '本次生成结果')
    f.finish()
    await ui.refresh()
    expect(client.collaboration!.view.getState().runs?.[0].phase).toBe('settling')
    expect(client.getRun('old:run')?.outputs).toEqual([])
    f.settle()
    await ui.refresh()
    expect(client.getRun('old:run')).toMatchObject({ phase: 'completed', outputs: ['本次生成结果'], workflowTaskId: f.taskId })
    expect(peer.store.getState().nodes[0].data.value).toBe('本次生成结果')
    expect(f.submissions()).toBe(1)
    expect(legacy.update).not.toHaveBeenCalled()
  } finally { client.dispose(); peer.dispose() }
})

it('recovers an unknown submission after reconnect and reload without creating another task', async () => {
  const f = workflowFixture(), first = await f.start()
  f.loseReply()
  try {
    const ui = first.collaboration!.view.generation!
    await expect(ui.submit([nodeId], await ui.quote([nodeId]))).rejects.toMatchObject({ requestPhase: 'sent_unknown' })
    f.server.disconnect('1')
    await first.collaboration!.view.retry()
    await ui.refresh()
    expect(first.collaboration!.view.getState().runs?.[0]).toMatchObject({ phase: 'running', taskId: f.taskId })
    await expect(ui.quote([nodeId])).rejects.toMatchObject({ code: 'NODE_BUSY' })
  } finally { first.dispose() }
  const second = await f.start()
  try {
    const ui = second.collaboration!.view.generation!
    await ui.refresh()
    expect(second.collaboration!.view.getState().runs?.[0].taskId).toBe(f.taskId)
    f.server.result(f.taskId, 'success', '恢复完成')
    f.finish(); f.settle()
    await ui.refresh()
    expect(second.collaboration!.view.getState().runs?.[0].phase).toBe('succeeded')
    expect(f.submissions()).toBe(1)
  } finally { second.dispose() }
})

it('does not assign another task output to the original Agent call', async () => {
  const f = workflowFixture(), client = await f.start()
  try {
    const agent = createCanvasAgentAdapter(client)
    await agent.execute(preflight, undefined, 'a:preflight', 's')
    expect(await agent.execute(submit, undefined, 'a:run', 's')).toMatchObject({ status: 'submitted' })
    f.server.result('999', 'success', '其他任务的内容')
    f.finish(); f.settle()
    await client.collaboration!.view.generation!.refresh()
    expect(client.getRun('a:run')).toMatchObject({ phase: 'monitoring_unknown', outputs: [] })
  } finally { client.dispose() }
})

it('fences the original missing command before unlocking another attempt', async () => {
  const f = workflowFixture(), client = await f.start()
  try {
    const ui = client.collaboration!.view.generation!
    f.drop()
    await expect(ui.submit([nodeId], await ui.quote([nodeId]))).rejects.toMatchObject({ requestPhase: 'sent_unknown' })
    await expect(ui.quote([nodeId])).rejects.toMatchObject({ code: 'NODE_BUSY' })
    await ui.refresh()
    expect(client.collaboration!.view.getState().runs?.[0].phase).toBe('cancelled')
    expect(f.request.mock.calls.at(-1)![0]).toMatch(/\/cancel$/)
    expect(f.submissions()).toBe(1)
  } finally { client.dispose() }
})

it.each(['permission', 'price', 'draft', 'lock', 'account', 'disconnect', 'view', 'version'] as const)('does not dispatch after a change to %s', async (reason) => {
  const f = workflowFixture(), client = await f.start(), peer = createCanvasContext(canvasId, undefined, f.server.connector('2'))
  peer.setOwnership('active')
  try {
    const shared = client.collaboration!, ui = shared.view.generation!, agent = createCanvasAgentAdapter(client)
    const quote = await ui.quote([nodeId])
    if (reason === 'permission') { f.server.permitGeneration(false); await shared.refresh() }
    if (reason === 'draft') { await shared.view.select(nodeId); shared.view.change(nodeId, '草稿') }
    if (reason === 'lock') { await peer.initialize('read'); await peer.collaboration!.view.select(nodeId); await shared.refresh() }
    if (reason === 'disconnect') { f.server.disconnect('1'); await shared.view.retry() }
    if (reason === 'version') f.server.result('1234', 'success', '另一端的新内容')
    if (reason === 'view') shared.releaseView()
    if (reason === 'price' || reason === 'account') {
      expect(await agent.execute(preflight, undefined, 'a:preflight', 's')).toMatchObject({ status: 'preflight' })
      if (reason === 'price') f.reprice()
      expect(await agent.execute(submit, undefined, 'a:run', reason === 'account' ? 'another' : 's')).toMatchObject({ status: 'rejected' })
    } else await expect(ui.submit([nodeId], quote)).rejects.toBeDefined()
    expect(f.submissions()).toBe(0)
  } finally { client.dispose(); peer.dispose() }
})

it.each(['detach', 'switch', 'clear'] as const)('holds the execution lock until the running task is visible after %s', async (action) => {
  const f = workflowFixture(), client = await f.start(), peer = createCanvasContext(canvasId, undefined, f.server.connector('2'))
  peer.setOwnership('active')
  try {
    await peer.initialize('read')
    const shared = client.collaboration!, view = shared.view, ui = view.generation!
    await view.select(nodeId)
    await ui.submit([nodeId], await ui.quote([nodeId]))
    if (action === 'detach') shared.releaseView()
    if (action === 'switch') await view.select('other')
    if (action === 'clear') await view.release(nodeId)
    await vi.waitFor(() => expect(view.getState().selectedId).not.toBe(nodeId))
    await expect(peer.collaboration!.view.select(nodeId)).rejects.toMatchObject({ code: 'NODE_LOCKED' })
    f.server.result(f.taskId, 'running', '初始内容')
    await ui.refresh()
    expect(f.submissions()).toBe(1)
    expect(view.getState().runs?.[0].phase).toBe('running')
    expect(view.getState().occupancy.has(nodeId)).toBe(false)
  } finally { client.dispose(); peer.dispose() }
})

it('rejects the old quote when the editor replaces a lease at the same version', async () => {
  const f = workflowFixture(), client = await f.start()
  try {
    const view = client.collaboration!.view, ui = view.generation!
    await view.select(nodeId)
    const original = await ui.quote([nodeId])
    await view.release(nodeId)
    await view.select(nodeId)
    await expect(ui.submit([nodeId], original)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    expect(f.submissions()).toBe(0)
  } finally { client.dispose() }
})

it('restores the Agent request and recognizes identical text only for the accepted task', async () => {
  const f = workflowFixture(), first = await f.start()
  try {
    const agent = createCanvasAgentAdapter(first)
    await agent.execute(preflight, undefined, 'a:preflight', 's')
    expect(await agent.execute(submit, undefined, 'a:run', 's')).toMatchObject({ status: 'submitted' })
    expect(first.collaboration!.view.getState().selectedId).toBeFalsy()
  } finally { first.dispose() }
  const second = await f.start()
  try {
    const ui = second.collaboration!.view.generation!
    await ui.refresh()
    f.server.result(f.taskId, 'success', '初始内容')
    f.finish(); f.settle()
    await ui.refresh()
    expect(second.getRun('a:run')).toMatchObject({ phase: 'completed', outputs: ['初始内容'], workflowTaskId: f.taskId })
    expect(f.submissions()).toBe(1)
  } finally { second.dispose() }
})

it('admits just one dispatch for concurrent confirmation, double click and Agent execution', async () => {
  const f = workflowFixture(), client = await f.start()
  try {
    const ui = client.collaboration!.view.generation!, agent = createCanvasAgentAdapter(client)
    const quote = await ui.quote([nodeId])
    await agent.execute(preflight, undefined, 'a:preflight', 's')
    const [initial, duplicate, tool] = await Promise.allSettled([ui.submit([nodeId], quote), ui.submit([nodeId], quote),
      agent.execute(submit, undefined, 'a:run', 's')])
    expect(initial.status).toBe('fulfilled')
    expect(duplicate.status).toBe('rejected')
    expect(tool).toMatchObject({ status: 'fulfilled', value: { status: 'rejected' } })
    expect(f.submissions()).toBe(1)
  } finally { client.dispose() }
})

it('ignores personal observations while a shared Agent receipt is missing and follows the recovered ID', async () => {
  const f = workflowFixture(), client = await f.start()
  try {
    const agent = createCanvasAgentAdapter(client)
    await agent.execute(preflight, undefined, 'lost:preflight', 's')
    f.loseReply()
    expect(await agent.execute(submit, undefined, 'lost:run', 's')).toMatchObject({ status: 'submission_unknown' })
    client.runs.observe({ taskStatus: 'SUCCESS', version: '9', nodes: [{ id: nodeId, type: 'text', position: { x: 0, y: 0 },
      data: { taskInfo: { taskId: '999', status: 'success' }, value: '其他任务的内容' } }] })
    expect(client.getRun('lost:run')).toMatchObject({ phase: 'submission_unknown', outputs: [] })
    f.server.disconnect('1')
    await client.collaboration!.view.retry()
    const ui = client.collaboration!.view.generation!
    await ui.refresh()
    f.server.result(f.taskId, 'success', '恢复原任务')
    f.finish(); f.settle()
    await ui.refresh()
    expect(client.getRun('lost:run')).toMatchObject({ phase: 'completed', workflowTaskId: f.taskId, outputs: ['恢复原任务'] })
    expect(f.submissions()).toBe(1)
  } finally { client.dispose() }
})

it('releases earlier locks and submits nothing if another actor wins the second target of a batch', async () => {
  const f = workflowFixture(), client = await f.start(), peer = createCanvasContext(canvasId, undefined, f.server.connector('2'))
  peer.setOwnership('active')
  try {
    await peer.initialize('read')
    const agent = createCanvasAgentAdapter(client)
    const ids = ['other', nodeId]
    for (const [index, id] of ids.entries()) {
      expect(await agent.execute({ ...preflight, nodeId: id }, undefined, 'batch:preflight:' + index, 's')).toMatchObject({ status: 'preflight' })
    }
    f.server.refuseNextAcquire(nodeId)
    const result = await agent.execute({ action: 'workflow.run', expectedVersion: '8', nodeIds: ids,
      approvedGenerations: { other: submit.approvedGeneration, [nodeId]: submit.approvedGeneration },
      runRequestIds: { other: 'batch:run:0', [nodeId]: 'batch:run:1' } }, undefined, 'batch:run', 's')
    expect(result).toMatchObject({ status: 'rejected', error: { code: 'NODE_BUSY' } })
    expect(f.request.mock.calls.every(([path]) => path.endsWith('&quote=true'))).toBe(true)
    expect(client.getRun('batch:run:0')).toBeNull()
    await peer.collaboration!.view.select('other')
    expect(peer.collaboration!.view.getState().selectedId).toBe('other')
  } finally { client.dispose(); peer.dispose() }
})

describe('shared groups, selections and tool nodes', () => {
  const pair = async (media = false, noExtensions = false) => {
    const server = createServer()
    if (noExtensions) server.removeNodeExtension()
    if (media) server.seedImage()
    const first = createCanvasContext(canvasId, undefined, server.connector('1'))
    const peer = createCanvasContext(canvasId, undefined, server.connector('2'))
    for (const client of [first, peer]) {
      client.setOwnership('active')
      await client.initialize('read')
    }
    return { first, peer, server, one: first.collaboration!.view, two: peer.collaboration!.view,
      dispose() { first.dispose(); peer.dispose() } }
  }
  it('syncs a collaborator cutting an owner connection, undoing it and observing the owner cut it again', async () => {
    const f = await pair()
    try {
      const owner = f.one.graph!
      const peer = f.two.graph!
      await owner.apply({ type: 'connect', source: nodeId, target: 'other' })
      const edge = f.server.snapshot('1').graph.edges[0]
      const check = (expected: string[]) => {
        for (const client of [f.first, f.peer]) {
          expect(client.store.getState().edges.map(item => item.id)).toEqual([...expected, 'virtual-edge-1'])
          expect(client.store.getState().nodes.map(item => item.id)).toEqual([nodeId, 'other', 'virtual-1'])
        }
        expect(owner.version()).toBe(peer.version())
      }
      check([edge.id])
      const cut = { type: 'delete' as const, ids: [], edgeIds: [edge.id] }
      await peer.apply(cut, peer.version())
      check([])
      await f.two.history!.apply('undo')
      check([edge.id])
      await owner.apply(cut, owner.version())
      await f.peer.collaboration!.refresh()
      check([])
    } finally { f.dispose() }
  })

  it.each(['imageLayoutTool', 'videoEditorTool', 'directorDeskTool'] as const)(
    'keeps empty %s nodes on both peers after refresh', async (nodeType) => {
      legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: nodeType, visible: 1, enabled: 1 }] })
      const f = await pair()
      try {
        const [id] = await f.two.graph!.apply({ type: 'createTool', nodeType, position: { x: 400, y: 200 } })
        await f.first.collaboration!.refresh()
        const node = f.peer.store.getState().nodes.find(item => item.id === id)
        expect(node?.type).toBe(nodeType)
        expect(node?.data.value).toBeFalsy()
        expect(f.first.store.getState().nodes.find(item => item.id === id)).toEqual(node)
      } finally { f.dispose() }
    })

  it('shares native tool edits and creates missing input nodes with their edges under the same grant', async () => {
    legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: 'highDefinitionTool', visible: 1, enabled: 1 }] })
    const f = await pair()
    try {
      const [id] = await f.one.graph!.apply({ type: 'createTool', nodeType: 'highDefinitionTool', position: { x: 800, y: 40 } })
      const read = () => f.peer.store.getState().nodes.find(n => n.id === id)!.data
      await f.one.select(id)
      const guard = f.one.graph!.parameterGuard!(id)
      await expect(f.two.select(id)).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      const ops = nodeOperationsFor(f.one)
      ops.change(id, { tool: { resolution: '2K' } })
      ops.change(id, { tool: { resolution: '4K' } })
      ops.change(id, { title: '测试高清' })
      expect(read().title).not.toBe('测试高清')
      await f.one.graph!.flushParameters!(id)
      expect(read()).toMatchObject({ title: '测试高清', params: { resolution: '4K' } })
      expect(guard()).toBe(true)
      const [created] = await ops.edit(id).save({ type: 'createInputs', id })
      expect(f.peer.store.getState().edges).toContainEqual(expect.objectContaining({ source: created, target: id }))
      expect(f.server.lastRequest()!.operations.map(op => op.type)).toEqual(['patchNode', 'createNode', 'createEdge'])
      await expect(ops.edit(id).save({ type: 'createInputs', id })).rejects.toThrow()
      await f.one.release(id)
      await f.one.select(id)
      expect(guard()).toBe(false)
      await f.peer.collaboration!.refresh()
      expect(read()).toMatchObject({ title: '测试高清', params: { resolution: '4K' } })
      expect(legacy.update).not.toHaveBeenCalled()
    } finally { f.dispose() }
  })

  it('shares the selected image result, fences an old lease, and creates a linked tool without running it', async () => {
    legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: 'highDefinitionTool', visible: 1, enabled: 1 }] })
    const f = await pair(true)
    try {
      const source = () => f.peer.store.getState().nodes.find(n => n.id === 'media')!
      const original = source().data.product
      const action = { type: 'selectResult' as const, id: 'media', url: 'https://example.test/b.png' }
      await f.one.select('media')
      const edit = f.one.graph!.edit('media')
      expect(edit.isCurrent()).toBe(true)
      await expect(f.two.graph!.apply(action)).rejects.toThrow()
      await expect(f.two.select('media')).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      await edit.save(action)
      expect(edit.isCurrent()).toBe(false)
      expect(source().data).toMatchObject({ value: action.url, product: original })
      expect(f.server.lastRequest()).toMatchObject({ lockMode: 'PREHELD', lockTokens: [{ nodeId: 'media' }] })
      await f.peer.collaboration!.refresh()
      expect(source().data).toMatchObject({ value: action.url, product: original })
      const [tool] = await nodeOperationsFor(f.one).addNext('media', 'highDefinitionTool', { x: 500, y: 0 })
      expect(f.peer.store.getState().edges).toContainEqual(expect.objectContaining({ source: 'media', target: tool }))
      expect(f.server.lastRequest()!.operations.map(op => op.type)).toEqual(['patchNode', 'createNode', 'createEdge'])
      const previous = f.one.graph!.edit('media')
      await f.one.release('media')
      await f.one.select('media')
      expect(previous.isCurrent()).toBe(false)
      await expect(previous.save(action)).rejects.toThrow()
      expect(f.server.committed()).toBe(2)
      expect(legacy.update).not.toHaveBeenCalled()
    } finally { f.dispose() }
  })

  it('publishes all crop children in one command and removes only that group on undo', async () => {
    const f = await pair(true)
    try {
      await f.one.select('media')
      const edit = f.one.graph!.edit('media')
      const original = f.server.snapshot('1').graph
      const ids = await edit.save({ type: 'gridCrop', id: 'media', sourceUrl: 'https://example.test/a.png', groupId: 'parts',
        crops: [0, 1].map(index => ({ index, nodeId: 'tile-' + index, url: 'https://example.test/tile-' + index + '.png',
          column: index + 1, row: 1, x: index * 100, y: 0, width: 100, height: 100 })) })
      expect(ids).toEqual(['parts', 'tile-0', 'tile-1'])
      expect(f.server.lastRequest()).toMatchObject({ lockMode: 'PREHELD', expectedNodeRevisions: { media: '1' } })
      expect(f.peer.store.getState().nodes.filter(n => n.parentId === 'parts')).toHaveLength(2)
      expect(f.server.committed()).toBe(1)
      await f.one.history!.apply('undo')
      expect(f.server.snapshot('1').graph).toEqual(original)
    } finally { f.dispose() }
  })

  it('projects parents before children on both peers, reopens and undoes a group without losing virtual edges', async () => {
    const f = await pair()
    try {
      const original = f.server.snapshot('1').graph
      const [id] = await f.one.graph!.apply({ type: 'group', ids: [nodeId, 'other'] })
      expect(f.server.lastRequest()).toMatchObject({ lockMode: 'ATOMIC_EPHEMERAL',
        expectedNodeRevisions: { [nodeId]: '5' } })
      for (const context of [f.first, f.peer]) {
        const { nodes } = context.store.getState()
        expect(nodes[0]).toMatchObject({ id, type: 'group' })
        expect(nodes.filter(n => n.parentId === id).map(n => n.id)).toEqual([nodeId, 'other'])
      }
      await f.peer.collaboration!.refresh()
      expect(f.peer.store.getState().nodes[0].id).toBe(id)
      await f.one.history!.apply('undo')
      expect(f.server.snapshot('1').graph).toEqual(original)
      await f.one.history!.apply('redo')
      expect(f.server.snapshot('1').graph.nodes.filter(n => n.parentId === id)).toHaveLength(2)
      await f.one.graph!.apply({ type: 'renameGroup', id, title: '演示分组' })
      expect(f.peer.store.getState().nodes.find(n => n.id === id)?.data.title).toBe('演示分组')
      await f.one.graph!.apply({ type: 'ungroup', id })
      expect(f.server.snapshot('1').graph).toEqual(original)
      expect(legacy.update).not.toHaveBeenCalled()
    } finally { f.dispose() }
  })

  it('rejects the entire selection when a peer holds one child and recovers a single layout receipt', async () => {
    const f = await pair()
    try {
      const ids = [nodeId, 'other']
      await f.two.select('other')
      const before = f.server.snapshot('1')
      await expect(f.one.graph!.apply({ type: 'group', ids })).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      expect(f.server.snapshot('1')).toEqual(before)
      await f.two.release('other')
      const [id] = await f.one.graph!.apply({ type: 'group', ids })
      await f.two.select('other')
      const grouped = f.server.snapshot('1')
      await expect(f.one.graph!.apply({ type: 'ungroup', id })).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      expect(f.server.snapshot('1')).toEqual(grouped)
      await f.two.release('other')
      f.server.dropReply()
      await expect(f.one.graph!.apply({ type: 'layout', ids, mode: 'vertical' })).rejects.toMatchObject({ code: 'SUBMISSION_UNKNOWN' })
      await f.one.retry()
      expect(f.server.committed()).toBe(2)
      expect(f.first.store.getState().nodes).toEqual(f.peer.store.getState().nodes)
      await f.one.history!.apply('undo')
      expect(f.server.snapshot('1').graph).toEqual(grouped.graph)
    } finally { f.dispose() }
  })

  it('uses the owner permissions for both peers even when the actor can edit personal timelines', async () => {
    legacy.tools.mockImplementation((_options, scope) => Promise.resolve({
      code: 'SUCCESS', data: [{ tool_key: 'videoEditorTool', visible: 1, enabled: scope === canvasId ? 0 : 1 }],
    }))
    const f = await pair()
    try {
      for (const query of [legacy.modelPermission, legacy.tools]) {
        expect(query.mock.calls.map(([, scope]) => scope)).toEqual([canvasId, canvasId])
      }
      for (const view of [f.one, f.two]) {
        await expect(view.graph!.apply({ type: 'createTool', nodeType: 'videoEditorTool', position: { x: 400, y: 200 } }))
          .rejects.toMatchObject({ code: 'READ_ONLY' })
      }
      expect(f.server.editorProject).not.toHaveBeenCalled()
    } finally { f.dispose() }
  })
  it.each([
    ['videoEditorTool', 'video', 'video/mp4'], ['videoEditorTool', 'audio', 'audio/mpeg'],
    ['directorDeskTool', 'image', 'image/png'], ['directorDeskTool', 'video', 'video/mp4'],
  ] as const)('publishes a collaborator’s %s %s export and connection to both peers', async (nodeType, kind, type) => {
    legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: nodeType, visible: 1, enabled: 1 }] })
    const f = await pair()
    const frame = document.body.appendChild(document.createElement('iframe'))
    try {
      const [id] = await f.two.graph!.apply({ type: 'createTool', nodeType, position: { x: 100, y: 100 } })
      const view = frame.contentDocument!.defaultView!
      const bytes = new Uint8Array([1, 2, 3])
      const file = new view.File([bytes], 'output.' + ({ image: 'png', video: 'mp4', audio: 'mp3' })[kind], { type })
      // jsdom lacks Blob.arrayBuffer(), used to identify repeated exports.
      Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer })
      const dir = `1/canvas/${canvasId}/`
      const url = 'https://example.test/' + dir + file.name
      legacy.put.mockResolvedValue({ url })
      legacy.dimensions.mockResolvedValue({ width: 800, height: 450 })
      vi.stubGlobal('URL', class extends URL {
        static createObjectURL() { return 'blob:local' }
        static revokeObjectURL() {}
      })
      const transport = vi.fn(async (path: string, init: RequestInit) => {
        const data = path.endsWith('/upload/sts/token')
          ? { dir, userId: '2', accessKeyId: 'fixture', accessKeySecret: 'fixture', securityToken: 'fixture',
            bucket: 'fixture', region: 'oss-cn-hangzhou', expiration: new Date(Date.now() + 60000).toISOString() }
          : { assetId: '42', fileUrl: url, localExportReceipt: 'a'.repeat(43) }
        return Response.json({ code: 'SUCCESS', data })
      })
      vi.stubGlobal('fetch', transport)
      if (nodeType === 'videoEditorTool') {
        const editor = await f.two.editors!.videoEditor(id)
        await editor.attachExport({ mediaType: kind, url: await editor.upload(file) })
      } else {
        const project = { document: { type: 'director', content: { nodes: [], version: 1, environment: {} } }, curves: null } as DirectorDeskProject
        const editor = await f.two.editors!.directorDesk(id)
        await editor.export({ file, kind }, project)
      }
      expect(legacy.put).toHaveBeenCalledTimes(1)
      expect(legacy.put.mock.calls[0][1]).toBeInstanceOf(File)
      expect(transport.mock.calls.map(([path]) => path.split('/upload/')[1])).toEqual(['sts/token', 'asset'])
      for (const [, init] of transport.mock.calls) {
        expect(new Headers(init.headers).get('x-canvas-actor')).toBe('2')
        expect(JSON.parse(String(init.body))).toMatchObject({ canvasId })
      }
      for (const client of [f.first, f.peer]) {
        const { nodes, edges } = client.store.getState()
        const result = nodes.find(node => node.type === kind && node.data.value === url)
        expect(result).toBeDefined()
        expect(nodes.find(node => node.id === id)?.data.value).toBe(url)
        expect(edges).toContainEqual(expect.objectContaining({ source: id, target: result!.id }))
      }
    } finally { frame.remove(); f.dispose() }
  })
  it('hands a saved timeline to the other editor and reopens without a duplicate local draft', async () => {
    legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: 'videoEditorTool', visible: 1, enabled: 1 }] })
    const f = await pair()
    try {
      const [id] = await f.one.graph!.apply({ type: 'createTool', nodeType: 'videoEditorTool', position: { x: 400, y: 200 } })
      const scope = { canvasId, nodeId: id }
      let cloud: object | null = null
      f.server.editorProject.mockImplementation(async (node, input) => {
        expect(node).toBe(id)
        if (input && 'document' in input && 'mediaRefs' in input) {
          cloud = copy({ ...scope, createdAt: '1', updatedAt: '2', document: input.document, mediaRefs: input.mediaRefs })
        }
        return copy(cloud)
      })
      const editor = await f.two.editors!.videoEditor(id)
      const drafts = createVideoDraft(editor, localStorage)
      const bridge = createVideoEditorBridge(editor, () => true, drafts)
      expect(drafts.prepare(await bridge.getProject(scope))).toEqual([])
      const content = { document: { schemaVersion: 1, metadata: { name: '协作者剪辑' }, currentSceneId: 'main', clips: [],
        settings: { fps: 30, canvasWidth: 1920, canvasHeight: 1080 }, scenes: [{ id: 'main', name: '主场景',
          tracks: { main: { id: 'track', elements: [] }, overlay: [], audio: [] } }] }, mediaRefs: [] }
      drafts.write(content)
      await bridge.saveProject({ ...scope, ...content })
      drafts.write(content)
      expect(drafts.hasPending()).toBe(false)
      await f.two.release(id)
      const owner = await f.one.editors!.videoEditor(id)
      expect(await owner.getProject()).toMatchObject(content)
      await f.one.release(id)
      const reopened = await f.two.editors!.videoEditor(id)
      const project = await createVideoEditorBridge(reopened, () => true).getProject(scope)
      expect(project).toMatchObject(content)
      expect(createVideoDraft(reopened, localStorage).prepare(project)).toEqual([])
    } finally { f.dispose() }
  })

  it('keeps a timeline editable after a peer moves its input and fences stale exports and disconnected saves', async () => {
    legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: 'videoEditorTool', visible: 1, enabled: 1 }] })
    const f = await pair()
    try {
      const [source] = await f.one.graph!.apply({ type: 'create', nodeType: 'video', position: { x: 0, y: 200 } })
      const [id] = await f.one.graph!.apply({ type: 'createTool', nodeType: 'videoEditorTool', position: { x: 400, y: 200 } })
      await f.one.graph!.apply({ type: 'connect', source, target: id })
      const editor = await f.one.editors!.videoEditor(id)
      await expect(editor.getProject()).resolves.toBeNull()
      await f.two.graph!.apply({ type: 'move', positions: [{ id: source, x: 42, y: 50 }] })
      editor.assertActive()
      const input = { document: { schemaVersion: 1, metadata: { name: '时间线' }, currentSceneId: 'main', clips: [],
        settings: { fps: 30, canvasWidth: 1920, canvasHeight: 1080 } }, mediaRefs: [] }
      await editor.saveProject(input)
      expect(f.server.editorProject).toHaveBeenLastCalledWith(id, expect.objectContaining({
        collaboration: expect.objectContaining({ sessionId: 'session-1', lockEpoch: expect.any(String), token: expect.any(String) }),
      }))
      await expect(editor.upload(new File([], 'out.mp4', { type: 'video/mp4' }))).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
      f.server.disconnect('1')
      await expect(editor.saveProject(input)).rejects.toThrow()
      expect(f.server.editorProject).toHaveBeenCalledTimes(2)
    } finally { f.dispose() }
  })
  it.each(['owner', 'collaborator'])('syncs video mode changes by the %s before connecting a source', async (role) => {
    legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: 'videoProcessTool', visible: 1, enabled: 1 }] })
    const f = await pair()
    try {
      const view = role === 'owner' ? f.one : f.two
      const other = role === 'owner' ? f.peer : f.first
      const [id] = await view.graph!.apply({ type: 'createTool', nodeType: 'videoProcessTool', position: { x: 4, y: 2 } })
      await view.select(id)
      expect(view.getState().isOwner).toBe(role === 'owner')
      for (const mode of ['async_video_extension_create', 'async_video_editing_create'] as const) {
        const params = getDefaultParamsForModel(mode, 'seedance-2.5', '编辑')
        nodeOperationsFor(view).change(id, { tool: params })
        await view.graph!.flushParameters!(id)
        expect(other.store.getState().nodes.find(node => node.id === id)?.data.params).toMatchObject(params)
        expect(view.getState().canEdit).toBe(true)
        expect(view.getState().parameterDraft).toBeUndefined()
      }
      await other.collaboration!.refresh()
      expect(other.store.getState().nodes.find(node => node.id === id)?.data.params)
        .toMatchObject({ algorithmTaskType: 'async_video_editing_create', duration: -1 })
    } finally { f.dispose() }
  })

  it('keeps active tool edits distinct from idle heartbeats and a later grant on the same node', async () => {
    legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: 'videoProcessTool', visible: 1, enabled: 1 }] })
    vi.useFakeTimers()
    const f = await pair()
    try {
      const [id] = await f.one.graph!.apply({ type: 'createTool', nodeType: 'videoProcessTool', position: { x: 4, y: 2 } })
      const session = await f.one.editors!.videoProcess(id)
      const pulse = async () => { f.server.pulse(); await vi.advanceTimersByTimeAsync(5000) }
      await pulse()
      await pulse()
      expect(f.server.activity).toEqual([true, false])
      for (let i = 0; i < 62; i++) {
        session.recordActivity()
        await pulse()
        expect(f.server.activity.at(-1)).toBe(true)
      }
      expect(f.server.activity).toHaveLength(64)
      await f.one.release(id)
      await f.one.select(id)
      session.recordActivity()
      await pulse()
      expect(f.server.activity.at(-1)).toBe(false)
      expect(f.server.committed()).toBe(1)
    } finally { f.dispose(); vi.useRealTimers() }
  })
  it('rejects a stale prompt after a peer edit or a session replacement', async () => {
    const f = await pair()
    try {
      const editor = nodeOperationsFor(f.one)
      await f.one.select(nodeId)
      editor.change(nodeId, { prompt: '过期输入' })
      await f.two.graph!.apply({ type: 'move', positions: [{ id: 'other', x: 600, y: 500 }] })
      await expect(f.one.graph!.flushParameters!(nodeId)).rejects.toThrow()
      expect(f.one.getState()).toMatchObject({ canEdit: false, synchronized: false, parameterDraft: '过期输入' })
      expect(() => editor.change(nodeId, { prompt: '覆盖失败草稿' })).toThrow()
      f.one.graph!.discardParameters!('过期输入')
      editor.change(nodeId, { prompt: '旧会话' })
      f.server.disconnect('1')
      await expect(f.one.graph!.flushParameters!(nodeId)).rejects.toThrow()
      await f.one.retry()
      expect(f.server.committed()).toBe(1)
      expect(legacy.update).not.toHaveBeenCalled()
    } finally { f.dispose() }
  })

  it('keeps an unsent prompt on reload without automatically replaying it', async () => {
    const f = await pair()
    const reopened = createCanvasContext(canvasId, undefined, f.server.connector('1'))
    try {
      await f.one.select(nodeId)
      nodeOperationsFor(f.one).change(nodeId, { prompt: '重开前的最后输入' })
      f.first.dispose()
      reopened.setOwnership('active')
      await reopened.initialize('read')
      const ui = reopened.collaboration!.view
      expect(ui.getState()).toMatchObject({ parameterDraft: '重开前的最后输入', synchronized: false, canEdit: false })
      expect(f.server.committed()).toBe(0)
      ui.graph!.discardParameters!('重开前的最后输入')
      expect(ui.getState()).toMatchObject({ synchronized: true, canEdit: true })
    } finally { reopened.dispose(); f.peer.dispose() }
  })

  it('commits the text draft and prompt in order when the resident view detaches', async () => {
    const f = await pair()
    try {
      await f.one.select(nodeId)
      f.one.change(nodeId, '新正文')
      nodeOperationsFor(f.one).change(nodeId, { prompt: '新提示词' })
      f.first.collaboration!.releaseView()
      await vi.waitFor(() => expect(f.one.getState().locked).toBe(false))
      expect(f.peer.store.getState().nodes[0].data).toMatchObject({ value: '新正文', params: { prompt: '新提示词' } })
      expect(f.server.committed()).toBe(2)
    } finally { f.dispose() }
  })

  it('routes Store copy and deletion through a single confirmed command for each action', async () => {
    const f = await pair(false, true)
    try {
      const controls = nodeOperationsFor(f.one)
      const [id] = await controls.copyNode(nodeId)
      expect(f.peer.store.getState().nodes.some(node => node.id === id)).toBe(true)
      await f.two.select(id)
      await expect(controls.deleteNodes([id])).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      await f.two.release(id)
      await controls.deleteNodes([id])
      expect(f.peer.store.getState().nodes.some(node => node.id === id)).toBe(false)
      expect(f.server.committed()).toBe(2)
      expect(legacy.update).not.toHaveBeenCalled()
    } finally { f.dispose() }
  })
  it('saves specialist parameters under the original lease and fences the old dialog after reconnect', async () => {
    legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: 'videoProcessTool', visible: 1, enabled: 1 }] })
    const f = await pair()
    try {
      const [id] = await f.one.graph!.apply({ type: 'createTool', nodeType: 'videoProcessTool', position: { x: 400, y: 200 } })
      const session = await f.one.editors!.videoProcess(id)
      await expect(f.two.editors!.videoProcess(id)).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      await session.save({ ...session.getState().params, prompt: '镜头一' })
      await session.save({ ...session.getState().params, prompt: '镜头二' })
      expect(f.peer.store.getState().nodes.find(node => node.id === id)?.data.params).toMatchObject({ prompt: '镜头二' })
      expect(f.server.lastRequest()).toMatchObject({ lockMode: 'PREHELD', lockTokens: [{ nodeId: id }] })
      f.server.disconnect('1')
      await f.one.retry()
      expect(session.getState().active).toBe(false)
      await expect(session.save({ prompt: '旧窗口' })).rejects.toThrow()
      expect(f.server.committed()).toBe(3)
    } finally { f.dispose() }
  })
  it('saves a storyboard only under its edit lock and preserves it through reconnect, undo and redo', async () => {
    legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: 'storyboardTool', visible: 1, enabled: 1 }] })
    const f = await pair()
    try {
      await expect(f.one.graph!.apply({ type: 'createTool', nodeType: 'poseTool', position: { x: 0, y: 0 } })).rejects.toMatchObject({ code: 'READ_ONLY' })
      const [id] = await f.one.graph!.apply({ type: 'createTool', nodeType: 'storyboardTool', position: { x: 400, y: 200 } })
      const edit = { type: 'configureTool' as const, id, title: '协同分镜', table: { columns: [{ field: 'scene', title: '分镜', width: 200 }], rowsHeight: [100], data: [{ scene: { type: 'text', value: '镜头一' } }] } }
      await expect(f.one.graph!.apply(edit)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
      await f.one.select(id)
      await expect(f.two.select(id)).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      await f.one.graph!.apply(edit)
      expect(f.server.lastRequest()).toMatchObject({ lockMode: 'PREHELD', lockTokens: [{ nodeId: id }] })
      expect(f.peer.store.getState().nodes.find(n => n.id === id)?.data).toMatchObject({ table: edit.table, title: edit.title })
      await f.one.release(id)
      f.server.disconnect('1')
      await f.one.retry()
      await f.one.history!.apply('undo')
      expect(f.server.snapshot('1').graph.nodes.find(n => n.id === id)?.data.title).not.toBe(edit.title)
      await f.one.history!.apply('redo')
      expect(f.server.snapshot('1').graph.nodes.find(n => n.id === id)?.data).toMatchObject({ title: edit.title, table: edit.table })
    } finally { f.dispose() }
  })

  it('submits selected storyboard rows through the resident editor and shares output and result with a second peer', async () => {
    legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: 'storyboardTool', visible: 1, enabled: 1 }] })
    const server = createServer()
    server.permitGeneration()
    const connector = server.connector('1')
    const requests: Array<{ path: string; body?: object }> = []
    let outputIds: string[] = []
    let toolId = ''
    const request = vi.fn(async (path: string, body?: object) => {
      requests.push({ path, body })
      if (path.includes('&quote=true')) {
        const input = body as { type: string; nodeId: string; expectedCanvasVersion: string }
        return { original_points: 0, discounted_points: 0, discount_applied: false, canvas_version: input.expectedCanvasVersion,
          billing_account_id: '1', pricing_version: 'p1', pricing_scope: 'STORYBOARD_IMAGES', tool_type: input.type,
          node_id: input.nodeId, can_submit: true, block_reason: null }
      }
      if (path.includes('/external-task?')) {
        const input = body as { commandId: string; nodeId: string; type: string; data: { childNodeIds: string[] } }
        expect(input).toMatchObject({ type: 'STORYBOARD_BATCH_GENERATE', nodeId: toolId })
        outputIds = input.data.childNodeIds
        expect(server.lockOwner(toolId)).toBe('1')
        expect(outputIds.map(id => server.lockOwner(id))).toEqual(['1', '1'])
        return { commandId: input.commandId, taskId: '77', externalTaskId: 'ext', actorUserId: '1',
          status: 'ACCEPTED', accountId: '1', pricingVersion: 'p1' }
      }
      if (path.includes('/result?')) return { taskId: '77', externalTaskId: 'ext', actorUserId: '1', canvasId,
        status: 'SUCCEEDED', dispatchStatus: 'SUCCEEDED', accountId: '1', pricingVersion: 'p1', failureCode: null,
        billingStatus: 'SETTLED', deductDetailId: '1', imageTaskId: '78', result: {} }
      throw new Error('unexpected task request')
    })
    const client = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi(id) {
      return { ...connector.createCanvasApi(id), tools: storage => new CanvasToolRuns(id, '1', 'test', storage, request) }
    } })
    const peer = createCanvasContext(canvasId, undefined, server.connector('2'))
    client.setOwnership('active'); peer.setOwnership('active')
    try {
      await client.initialize('read'); await peer.initialize('read')
      const one = client.collaboration!.view, two = peer.collaboration!.view
      ;[toolId] = await one.graph!.apply({ type: 'createTool', nodeType: 'storyboardTool', position: { x: 400, y: 200 } })
      await one.select(toolId)
      await expect(two.select(toolId)).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      const table = { columns: [{ field: 'scene', title: '镜头', width: 200 }], rowsHeight: [100, 100],
        data: [{ scene: { type: 'text', value: '第一幕' } }, { scene: { type: 'text', value: '第二幕' } }] }
      const params = { model: 'fixture', resolution: '1K' }
      nodeOperationsFor(one).change(toolId, { tool: { table, storyboardParams: params } })
      await one.graph!.flushParameters!(toolId)
      const session = await one.editors!.storyboard(toolId, { rows: [0, 1], params })
      const before = server.snapshot('1').graph.nodes.length
      const quote = await session.quote()
      expect(server.snapshot('1').graph.nodes).toHaveLength(before)
      await session.submit(quote)
      expect(outputIds).toHaveLength(2)
      for (const id of outputIds) {
        expect(peer.store.getState().nodes.find(node => node.id === id)).toMatchObject({ type: 'image' })
        server.resultFor(id, '77', 'https://example.test/story-output.png')
      }
      await session.refresh()
      await vi.waitFor(() => {
        for (const id of outputIds) expect(peer.store.getState().nodes.find(node => node.id === id)?.data)
          .toMatchObject({ value: 'https://example.test/story-output.png', taskInfo: { taskId: '77', status: 'success' } })
      })
      expect(requests.filter(entry => entry.path.includes('/external-task?') && !entry.path.includes('quote=true'))).toHaveLength(1)
      expect(legacy.update).not.toHaveBeenCalled()
    } finally { client.dispose(); peer.dispose() }
  })

  it('executes OCR under the real resident lease while another peer observes the shared tool', async () => {
    legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: 'textRedrawTool', visible: 1, enabled: 1 }] })
    const server = createServer()
    server.seedImage(); server.permitGeneration()
    const connector = server.connector('1')
    const requests: Array<{ path: string; body?: object }> = []
    const request = vi.fn(async (path: string, body?: object) => {
      requests.push({ path, body })
      if (path.includes('&quote=true')) {
        const input = body as { type: string; nodeId: string; expectedCanvasVersion: string }
        return { original_points: 0, discounted_points: 0, discount_applied: false, canvas_version: input.expectedCanvasVersion,
          billing_account_id: '1', pricing_version: 'p1', tool_type: input.type, node_id: input.nodeId, can_submit: true, block_reason: null }
      }
      if (path.includes('/external-task?')) {
        const input = body as { commandId: string; nodeId: string; type: string; data: object }
        expect(input.type).toBe('TEXT_REDRAWING_OCR')
        expect(input.data).not.toHaveProperty('childNodeIds')
        expect(server.lockOwner(input.nodeId)).toBe('1')
        expect(server.lockOwner('media')).toBe('1')
        return { commandId: input.commandId, taskId: '77', externalTaskId: 'ext', actorUserId: '1',
          status: 'ACCEPTED', accountId: '1', pricingVersion: 'p1' }
      }
      throw new Error('unexpected task request')
    })
    const client = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi(id) {
      return { ...connector.createCanvasApi(id), tools: storage => new CanvasToolRuns(id, '1', 'test', storage, request) }
    } })
    const peer = createCanvasContext(canvasId, undefined, server.connector('2'))
    client.setOwnership('active'); peer.setOwnership('active')
    try {
      await client.initialize('read'); await peer.initialize('read')
      const one = client.collaboration!.view, two = peer.collaboration!.view
      await one.select('media')
      const [tool] = await nodeOperationsFor(one).addNext('media', 'textRedrawTool', { x: 500, y: 0 })
      await one.select(tool)
      await expect(two.select(tool)).rejects.toMatchObject({ code: 'NODE_LOCKED' })
      const before = server.snapshot('1').graph.nodes.length
      const task = await one.editors!.nativeTool(tool, { kind: 'ocr' })
      const quote = await task.quote()
      expect(server.snapshot('1').graph.nodes).toHaveLength(before)
      await task.submit(quote)
      expect(server.snapshot('1').graph.nodes).toHaveLength(before)
      expect(peer.store.getState().edges).toContainEqual(expect.objectContaining({ source: 'media', target: tool }))
      expect(requests.filter(entry => entry.path.includes('/external-task?') && !entry.path.includes('quote=true'))).toHaveLength(1)
    } finally { client.dispose(); peer.dispose() }
  })

  it('prevents an unconfirmed execution from being grouped or deleted by a same-session batch', async () => {
    const f = workflowFixture(), client = await f.start()
    try {
      const view = client.collaboration!.view, ui = view.generation!
      await ui.submit([nodeId], await ui.quote([nodeId]))
      const ids = [nodeId, 'other']
      await expect(view.graph!.apply({ type: 'group', ids })).rejects.toMatchObject({ code: 'NODE_BUSY' })
      await expect(view.graph!.apply({ type: 'delete', ids, edgeIds: [] })).rejects.toMatchObject({ code: 'NODE_BUSY' })
      expect(f.server.committed()).toBe(0)
    } finally { client.dispose() }
  })
})

it('quotes and submits a formal draft through the resident writer and real collaboration lock', async () => {
  const server = createServer(); server.permitGeneration(); server.seedVideoDraft()
  const request = vi.fn(async (path: string, input?: object) => {
    const body = input as { draftOperations?: unknown[]; commandId?: string }
    if (path.endsWith('&quote=true')) return { original_points: 0, discounted_points: 0, discount_applied: false, can_submit: true,
      canvas_version: server.snapshot('1').collaborationVersion, pricing_version: body.draftOperations ? null : 'p1', billing_account_id: '1' }
    if (path.includes('getTask')) return { taskId: '12', actorUserId: '1', canvasId, accountId: '1', status: 'RUNNING', billingStatus: 'RESERVED', dispatchStatus: 'SENT' }
    if (path.includes('/workflow/invoke?')) return { taskId: '12', actorUserId: '1', accountId: '1', pricingVersion: 'p1', status: 'ACCEPTED', commandId: body.commandId }
    throw new Error('unexpected request')
  })
  const connector = server.connector('1')
  const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi(id) {
    return { ...connector.createCanvasApi(id), runs: storage => new CanvasRuns(id, '1', 'test', storage, request) }
  } })
  context.setOwnership('active')
  try {
    await context.initialize('read')
    context.store.setState({ modelsMap: { video: [{ value: 'text_to_video', params: [{ value: 'formal', params: [
      { field: 'resolution', formal_choices: [{ value: '1080p', label: '1080P' }] },
    ] }] }] } })
    const view = context.collaboration!.view
    await view.select('draft')
    const action = { type: 'createFormal', sourceId: 'draft', nodeId: 'formal-child', edgeId: 'formal-edge', resolution: '1080p' } as const
    const quote = await view.generation!.quoteFormal(action)
    await view.generation!.submitFormal(action, quote)
    expect(server.committed()).toBe(1)
    expect(server.snapshot('1').graph.nodes.find(node => node.id === 'formal-child')).toMatchObject({
      type: 'video', data: { params: { model: 'formal', resolution: '1080p', seedanceDraftSource: { nodeId: 'draft' } } },
    })
    expect(server.snapshot('1').graph.edges).toContainEqual(expect.objectContaining({ id: 'formal-edge', source: 'draft', target: 'formal-child' }))
    expect(server.lockOwner('draft')).toBe('1')
    expect(request.mock.calls.filter(([path]) => path.endsWith('&quote=true'))).toHaveLength(2)
    expect(request.mock.calls.filter(([path]) => path.includes('/workflow/invoke?') && !path.endsWith('&quote=true'))).toHaveLength(1)
  } finally { context.dispose() }
})

it.each([false, true])('executes an image process while selected=%s and holds every affected node during dispatch', async (selected) => {
  legacy.tools.mockResolvedValue({ code: 'SUCCESS', data: [{ tool_key: 'highDefinitionTool', visible: 1, enabled: 1 }] })
  const model = { model_name: 'fixture', parameters: { gen_count: { default: 1, choices: [{ value: 1, label: '1' }] } }, senoir_parameters: {} }
  legacy.models.mockResolvedValue({ code: 'SUCCESS', data: [{ config: JSON.stringify({ image: { text_to_image: { name: 'fixture', models: { fixture: model } } } }) }] })
  const server = createServer(); server.seedImage(); server.permitGeneration()
  const connector = server.connector('1')
  let dispatches = 0
  const request = vi.fn(async (path: string, body?: object) => {
    if (path.includes('quote=true')) {
      const input = body as { type: string; nodeId: string; expectedCanvasVersion: string }
      expect(server.snapshot('1').graph.nodes.some(node => node.id === input.nodeId)).toBe(true)
      return { original_points: 0, discounted_points: 0, discount_applied: false, canvas_version: input.expectedCanvasVersion,
        billing_account_id: '1', pricing_version: 'price', tool_type: input.type, node_id: input.nodeId, can_submit: true, block_reason: null }
    }
    if (path.includes('/result?')) return { taskId: '77', externalTaskId: 'process-ext', actorUserId: '1', canvasId,
      status: 'RUNNING', dispatchStatus: 'DISPATCHED', accountId: '1', pricingVersion: 'price', failureCode: null,
      billingStatus: 'NOT_REQUIRED', deductDetailId: null, result: null }
    if (path.includes('/external-task?')) {
      dispatches++
      const input = body as { commandId: string; nodeId: string; type: string; data: { childNodeIds: string[] } }
      expect(input.type).toBe('IMAGE_UPSCALE')
      for (const id of ['media', input.nodeId, ...input.data.childNodeIds]) expect(server.lockOwner(id)).toBe('1')
      return { commandId: input.commandId, taskId: '77', externalTaskId: 'process-ext', actorUserId: '1',
        status: 'ACCEPTED', accountId: '1', pricingVersion: 'price' }
    }
    throw new Error('unexpected process request')
  })
  const context = createCanvasContext(canvasId, undefined, { ...connector, createCanvasApi(id) {
    return { ...connector.createCanvasApi(id), runs: storage => new CanvasRuns(id, '1', 'test', storage, request),
      tools: storage => new CanvasToolRuns(id, '1', 'test', storage, request) }
  } })
  const peer = createCanvasContext(canvasId, undefined, server.connector('2'))
  context.setOwnership('active'); peer.setOwnership('active')
  try {
    await context.initialize('read'); await peer.initialize('read')
    if (selected) await context.collaboration!.view.select('media')
    const agent = createCanvasAgentAdapter(context)
    await agent.execute({ action: 'canvas.read', nodeIds: ['media'] }, undefined, 'read', 'original-chat')
    const before = server.snapshot('1').graph.nodes.length
    const plan = await agent.execute({ action: 'process.preflight', expectedVersion: '8', kind: 'image_upscale', sourceNodeId: 'media' }, undefined, 'old:prepare', 'original-chat')
    expect(plan.status, JSON.stringify(plan)).toBe('process_ready')
    expect(server.snapshot('1').graph.nodes).toHaveLength(before); expect(dispatches).toBe(0)
    if (plan.status !== 'process_ready') throw new Error('missing plan')
    const result = await agent.execute({ action: 'process.run', expectedVersion: plan.version, planId: plan.planId,
      nodeId: plan.nodeId, approvedGeneration: plan.generation }, undefined, 'old:run', 'original-chat')
    expect(result).toMatchObject({ status: 'process_submitted', operationId: 'old:run', nodeId: plan.nodeId, outputNodeIds: plan.outputNodeIds })
    expect(dispatches).toBe(1)
    expect(server.committed()).toBe(1)
    expect(peer.store.getState().nodes.some(node => node.id === plan.nodeId)).toBe(true)
    expect(context.collaboration!.view.getState().selectedId).toBe(selected ? 'media' : undefined)
    expect(server.lockOwner('media')).toBe(selected ? '1' : undefined)
    expect(context.runs.get('old:run')).toMatchObject({ operationId: 'old:run', phase: 'submitted' })
    expect(legacy.update).not.toHaveBeenCalled()
  } finally { context.dispose(); peer.dispose() }
})
