import { CollaborationError, decimal, maxVersion, newer } from './protocol'
import type { CanvasSnapshot, CommittedOperation, Decimal, JsonObject, NodeLease, PublicLease, SessionIdentity } from './protocol'
import { mergePatch } from './drafts'
import { allCanvasItems } from './graph'

export interface NodeDraft {
  nodeId: string
  baseRevision: Decimal
  patch: JsonObject
  removePaths: string[]
  conflict: boolean
}
export interface CollaborationState {
  snapshot: CanvasSnapshot | null
  requiredVersion: Decimal
  sync: 'loading' | 'ready' | 'recovering'
  edit: 'readonly' | 'opening' | 'active' | 'takeover-required' | 'replaced' | 'expired'
  session: SessionIdentity | null
  takeoverEpoch: Decimal | null
  leases: Record<string, PublicLease>
  ownedLeases: Record<string, NodeLease>
  selectedNodeId: string | null
  drafts: Record<string, NodeDraft>
}

export function editingSessionTakenElsewhere(edit: CollaborationState['edit']) {
  return edit === 'takeover-required' || edit === 'replaced'
}

export const initialState = (): CollaborationState => ({
  snapshot: null,
  requiredVersion: '0',
  sync: 'loading',
  edit: 'readonly',
  session: null,
  takeoverEpoch: null,
  leases: {},
  ownedLeases: {},
  selectedNodeId: null,
  drafts: {},
})

/** One instance per page. It never reads or writes the released editor's global store. */
export class CollaborationModel {
  private state = initialState()
  private listeners = new Set<() => void>()
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private update(next: CollaborationState) {
    this.state = next
    this.listeners.forEach(listener => listener())
  }

  expectVersion(version: Decimal) {
    const target = maxVersion(this.state.requiredVersion, decimal(version))
    this.update({ ...this.state, requiredVersion: target, sync: !this.state.snapshot || newer(target, this.state.snapshot.collaborationVersion) ? 'recovering' : this.state.sync })
  }

  installSnapshot(snapshot: CanvasSnapshot): boolean {
    decimal(snapshot.canvasId)
    decimal(snapshot.collaborationVersion)
    const bound = this.state.snapshot
    if (bound && snapshot.canvasId !== bound.canvasId) throw new CollaborationError('INVALID_PROTOCOL', '画布响应范围已变化，请重新打开')
    if (bound && snapshot.actorUserId !== bound.actorUserId) throw new CollaborationError('ACTOR_CHANGED', '登录用户已变化，请重新打开画布')
    if (
      newer(this.state.requiredVersion, snapshot.collaborationVersion) ||
      (this.state.snapshot && newer(this.state.snapshot.collaborationVersion, snapshot.collaborationVersion))
    )
      return false
    const drafts = Object.fromEntries(
      Object.entries(this.state.drafts).map(([id, draft]) => [
        id,
        {
          ...draft,
          conflict: draft.conflict || snapshot.nodeRevisions[id] !== draft.baseRevision,
        },
      ]),
    )
    this.update({ ...this.state, snapshot, requiredVersion: snapshot.collaborationVersion, sync: 'ready', drafts })
    return true
  }

  updateMembership(active: boolean) {
    const { snapshot } = this.state
    if (snapshot?.isOwner && snapshot.collaborationActive !== active) {
      this.update({ ...this.state, snapshot: { ...snapshot, collaborationActive: active } })
    }
  }

  committed(version: Decimal, operations: CommittedOperation[]): boolean {
    decimal(version)
    const current = this.state.snapshot
    if (current && !newer(version, current.collaborationVersion)) return true
    if (!current || this.state.sync !== 'ready' || BigInt(version) !== BigInt(current.collaborationVersion) + 1n) {
      this.expectVersion(version)
      return false
    }
    const items = allCanvasItems(current.graph)
    const graph = { ...current.graph, nodes: [...items.nodes], edges: [...items.edges] }
    const virtualNodeIds = new Set(current.graph.virtualNodes?.map(node => node.id))
    const virtualEdgeIds = new Set(current.graph.virtualEdges?.map(edge => edge.id))
    const nodeRevisions = { ...current.nodeRevisions }
    const edgeRevisions = { ...current.edgeRevisions }
    for (const op of operations) {
      switch (op.type) {
        case 'upsertNode': {
          if (op.virtual === true) virtualNodeIds.add(op.id)
          else if (op.virtual === false) virtualNodeIds.delete(op.id)
          const index = graph.nodes.findIndex(node => node.id === op.id)
          if (index >= 0) graph.nodes[index] = op.value
          else if (op.value.type === 'group') graph.nodes.unshift(op.value)
          else graph.nodes.push(op.value)
          nodeRevisions[op.id] = decimal(op.revision)
          break
        }
        case 'upsertEdge': {
          if (op.virtual === true) virtualEdgeIds.add(op.id)
          else if (op.virtual === false) virtualEdgeIds.delete(op.id)
          const index = graph.edges.findIndex(edge => edge.id === op.id)
          if (index >= 0) graph.edges[index] = op.value
          else if (decimal(op.revision) === '0') graph.edges.push(op.value)
          else {
            // Restores keep a sparse server sort order. Snapshots omit these keys,
            // so inserting by array index can silently swap the inputs of a task.
            this.expectVersion(version)
            return false
          }
          edgeRevisions[op.id] = decimal(op.revision)
          break
        }
        case 'edgesReordered': {
          const incoming = new Map(graph.edges.filter(edge => edge.target === op.targetNodeId).map(edge => [edge.id, edge]))
          if (
            incoming.size !== op.edgeIds.length ||
            new Set(op.edgeIds).size !== incoming.size ||
            !op.edgeIds.every(id => incoming.has(id))
          ) {
            this.expectVersion(version)
            return false
          }
          let index = 0
          graph.edges = graph.edges.map(edge => (edge.target === op.targetNodeId ? incoming.get(op.edgeIds[index++])! : edge))
          for (const id of op.edgeIds) edgeRevisions[id] = decimal(op.edgeRevisions[id])
          break
        }
        case 'deleteNode':
          virtualNodeIds.delete(op.id)
          graph.nodes = graph.nodes.filter(node => node.id !== op.id)
          for (const edge of graph.edges) {
            if (edge.source === op.id || edge.target === op.id) {
              virtualEdgeIds.delete(edge.id)
              delete edgeRevisions[edge.id]
            }
          }
          graph.edges = graph.edges.filter(edge => edge.source !== op.id && edge.target !== op.id)
          delete nodeRevisions[op.id]
          break
        case 'deleteEdge':
          virtualEdgeIds.delete(op.id)
          graph.edges = graph.edges.filter(edge => edge.id !== op.id)
          delete edgeRevisions[op.id]
          break
        default:
          // Metadata/reordering and future event kinds use an authoritative latest read.
          this.expectVersion(version)
          return false
      }
    }
    if (virtualNodeIds.size || current.graph.virtualNodes?.length) {
      graph.virtualNodes = graph.nodes.filter(node => virtualNodeIds.has(node.id))
      graph.nodes = graph.nodes.filter(node => !virtualNodeIds.has(node.id))
    }
    if (virtualEdgeIds.size || current.graph.virtualEdges?.length) {
      graph.virtualEdges = graph.edges.filter(edge => virtualEdgeIds.has(edge.id))
      graph.edges = graph.edges.filter(edge => !virtualEdgeIds.has(edge.id))
    }
    return this.installSnapshot({ ...current, collaborationVersion: version, graph, nodeRevisions, edgeRevisions })
  }

  sessionActive(identity: SessionIdentity) {
    const session = { sessionId: identity.sessionId, sessionEpoch: identity.sessionEpoch, connectionId: identity.connectionId }
    this.update({ ...this.state, session, edit: 'active', takeoverEpoch: null, ownedLeases: {} })
  }
  opening() {
    this.update({ ...this.state, edit: 'opening' })
  }
  takeoverRequired(epoch: Decimal) {
    this.update({ ...this.state, edit: 'takeover-required', takeoverEpoch: decimal(epoch), session: null, ownedLeases: {} })
  }
  readonly(reason: 'readonly' | 'replaced' | 'expired' = 'readonly') {
    this.update({ ...this.state, edit: reason, session: null, ownedLeases: {}, selectedNodeId: null })
  }
  disconnected() {
    this.update({ ...this.state, sync: 'recovering', leases: {}, ownedLeases: {}, selectedNodeId: null })
  }

  /** A busy target does not call this: the old selection/lease remains intact. */
  selectGranted(lease: NodeLease) {
    this.update({ ...this.state, selectedNodeId: lease.nodeId, ownedLeases: { ...this.state.ownedLeases, [lease.nodeId]: lease } })
  }
  rememberLease(lease: NodeLease) {
    this.update({ ...this.state, ownedLeases: { ...this.state.ownedLeases, [lease.nodeId]: lease } })
  }
  renewed(lease: NodeLease) {
    const owned = this.state.ownedLeases[lease.nodeId]
    if (!owned || owned.lockEpoch !== lease.lockEpoch || owned.token !== lease.token) return
    this.update({ ...this.state, ownedLeases: { ...this.state.ownedLeases, [lease.nodeId]: lease } })
  }
  clearSelection(nodeId: string) {
    if (this.state.selectedNodeId === nodeId) this.update({ ...this.state, selectedNodeId: null })
  }
  forgetLease(nodeId: string, epoch: Decimal) {
    const owned = this.state.ownedLeases[nodeId]
    if (owned && owned.lockEpoch !== epoch) return
    const ownedLeases = { ...this.state.ownedLeases }
    delete ownedLeases[nodeId]
    this.update({ ...this.state, ownedLeases, selectedNodeId: this.state.selectedNodeId === nodeId ? null : this.state.selectedNodeId })
  }
  replaceLocks(locks: PublicLease[]) {
    const leases = Object.fromEntries(locks.map(lease => [lease.nodeId, lease]))
    const ownedLeases = Object.fromEntries(
      Object.entries(this.state.ownedLeases).filter(
        ([id, owned]) =>
          leases[id]?.holderSessionId === this.state.session?.sessionId && leases[id]?.lockEpoch === owned.lockEpoch),
    )
    this.update({
      ...this.state,
      leases,
      ownedLeases,
      selectedNodeId:
        this.state.selectedNodeId && ownedLeases[this.state.selectedNodeId] ? this.state.selectedNodeId : null,
    })
  }
  draft(nodeId: string, patch: JsonObject, removePaths: string[] = []) {
    const current = this.state.drafts[nodeId]
    const baseRevision = current?.baseRevision ?? this.state.snapshot?.nodeRevisions[nodeId]
    if (baseRevision === undefined) throw new CollaborationError('NODE_NOT_FOUND', '节点尚未加载，不能编辑')
    const writes = (pointer: string) => {
      let value: unknown = patch
      for (const key of pointer
        .substring(1)
        .split('/')
        .map(item => item.replace(/~1/g, '/').replace(/~0/g, '~'))) {
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return false
        value = (value as Record<string, unknown>)[key]
      }
      return true
    }
    this.update({
      ...this.state,
      drafts: {
        ...this.state.drafts,
        [nodeId]: {
          nodeId,
          baseRevision,
          patch: mergePatch(current?.patch ?? {}, patch),
          removePaths: [...new Set([...(current?.removePaths ?? []).filter(path => !writes(path)), ...removePaths])],
          conflict: current?.conflict ?? false,
        },
      },
    })
  }
  discardDraft(nodeId: string) {
    const drafts = { ...this.state.drafts }
    delete drafts[nodeId]
    this.update({ ...this.state, drafts })
  }
  restoreDraft(draft: NodeDraft) {
    this.update({
      ...this.state,
      drafts: {
        ...this.state.drafts,
        [draft.nodeId]: {
          ...draft,
          conflict: draft.conflict || this.state.snapshot?.nodeRevisions[draft.nodeId] !== draft.baseRevision,
        },
      },
    })
  }
  /** Rebase only after this page confirmed its own write while still holding the node. */
  acknowledgeDraft(nodeId: string, savedPatch: JsonObject, savedPaths: string[]) {
    const current = this.state.drafts[nodeId]
    if (!current) return
    if (
      JSON.stringify(current.patch) === JSON.stringify(savedPatch) &&
      JSON.stringify(current.removePaths) === JSON.stringify(savedPaths)
    ) {
      this.discardDraft(nodeId)
      return
    }
    const revision = this.state.snapshot?.nodeRevisions[nodeId]
    if (!this.state.ownedLeases[nodeId] || revision === undefined) return
    this.update({ ...this.state, drafts: { ...this.state.drafts, [nodeId]: { ...current, baseRevision: revision, conflict: false } } })
  }
}
