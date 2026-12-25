import { allCanvasItems, descendants, groupRevisions, protectEdgeEndpoints } from './graph'
import {
  canonicalJson,
  CollaborationError,
  type CanvasEdge,
  type CanvasNode,
  type CanvasSnapshot,
  type CommitReceipt,
  type EditOperation,
  type Json,
  type JsonObject,
} from './protocol'

/** Select the latest confirmed local operation or its inverse. */
export type HistoryDirection = 'undo' | 'redo'
interface HistoryRuntime {
  snapshot(): CanvasSnapshot
  flush(): Promise<void>
  commit(input: { operations: EditOperation[]; expectedNodeRevisions: Record<string, string>; lockMode: 'ATOMIC_EPHEMERAL' }, confirm: (receipt: CommitReceipt) => void): Promise<unknown>
}
type Entry = {
  inverse: EditOperation[]
  expectedNodes: Map<string, CanvasNode>
  expectedEdges: Map<string, CanvasEdge>
  incidentEdges: Map<string, string[]>
  order: Map<string, string[]>
  restoredParents: Set<string>
  restoredEdges: Map<string, CanvasEdge>
}
const conflict = () => new CollaborationError('HISTORY_CONFLICT', '其他编辑已改变此操作涉及的内容，请核对画布')
const same = (a: unknown, b: unknown) => a === b || (a !== undefined && b !== undefined && canonicalJson(a) === canonicalJson(b))
const object = (value: Json | undefined): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value)
const escaped = (field: string) => field.replace(/~/g, '~0').replace(/\//g, '~1')
function ocrResult(value: Json | undefined) {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as Json
  } catch (_invalidOcrResult) {
    // OCR history only restores parsed editable text, never opaque task results.
    return undefined
  }
}
function revertFields(before: JsonObject, after: JsonObject, base: string, remove: string[]): JsonObject {
  const patch: JsonObject = {}
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const old = before[field],
      next = after[field]
    if (same(old, next)) continue
    const path = base + '/' + escaped(field)
    if (old === undefined) remove.push(path)
    else if (object(old) && object(next)) {
      const nested = revertFields(old, next, path, remove)
      if (Object.keys(nested).length) patch[field] = nested
    } else patch[field] = old
  }
  return patch
}

function inverseEntry(snapshot: CanvasSnapshot, receipt: CommitReceipt): Entry {
  const entry: Entry = {
    inverse: [],
    expectedNodes: new Map(),
    expectedEdges: new Map(),
    incidentEdges: new Map(),
    order: new Map(),
    restoredParents: new Set(),
    restoredEdges: new Map(),
  }
  const { nodes, edges } = allCanvasItems(snapshot.graph)
  const preNodes = new Map(nodes.map(node => [node.id, node]))
  const preEdges = new Map(edges.map(edge => [edge.id, edge]))
  const plusOne = (rev: string) => String(BigInt(rev) + 1n)
  const createdEdges: CanvasEdge[] = []
  for (const event of receipt.operations ?? []) {
    if (event.type === 'upsertNode') {
      entry.expectedNodes.set(event.id, event.value)
      const original = preNodes.get(event.id)
      if (original) {
        const removePaths: string[] = []
        const patch = revertFields(original, event.value, '', removePaths)
        const director = original.type === 'directorDeskTool'
        const media = director || ['image', 'video', 'audio', 'panoramaTool', 'poseTool', 'imageEditorTool', 'videoEditorTool', 'audioClipTool'].includes(original.type)
        const directorResultChanged =
          director &&
          !same(
            object(original.data.params) ? original.data.params.directorResultNodeId : undefined,
            object(event.value.data.params) ? event.value.data.params.directorResultNodeId : undefined,
          )
        const undoMedia =
          media &&
          (directorResultChanged ||
            !same(original.data.value, event.value.data.value) ||
            !same(original.data.product, event.value.data.product))
        // Media records are restored from the server's own command; never post task state or generated products.
        const protectedFields = new Set(['product', 'taskInfo', 'storyboardInfo'])
        if (object(patch.data)) {
          for (const field of protectedFields) delete patch.data[field]
          if (!Object.keys(patch.data).length) delete patch.data
        }
        const editablePaths = removePaths.filter(path => !path.startsWith('/data/') || !protectedFields.has(path.split('/')[2]))

        if (object(patch.data) && patch.data.table && original.data.table) patch.data.table = original.data.table
        if (object(patch.data) && patch.data.ocrInfo && object(original.data.ocrInfo)) {
          const info = original.data.ocrInfo
          const result = ocrResult(info.result)
          if (object(result) && Array.isArray(result.editTexts))
            patch.data.ocrInfo = { taskId: info.taskId, result: { editTexts: result.editTexts } }
          else delete patch.data.ocrInfo
          if (!Object.keys(patch.data).length) delete patch.data
        }
        if (Object.keys(patch).length || editablePaths.length || undoMedia)
          entry.inverse.push({
            type: 'patchNode',
            nodeId: event.id,
            nodeRevision: event.revision,
            patch,
            removePaths: editablePaths,
            ...(undoMedia && { undoMediaCommandId: receipt.commandId }),
          })
      } else {
        entry.inverse.push({ type: 'deleteNode', nodeId: event.id, nodeRevision: event.revision })
        entry.incidentEdges.set(event.id, [])
      }
    } else if (event.type === 'upsertEdge') {
      if (preEdges.has(event.id)) continue
      entry.expectedEdges.set(event.id, event.value)
      entry.inverse.push({ type: 'deleteEdge', edgeId: event.id, edgeRevision: event.revision })
      createdEdges.push(event.value)
    } else if (event.type === 'deleteNode') {
      const original = preNodes.get(event.id)
      if (!original) continue
      entry.inverse.push({ type: 'restoreNode', nodeId: event.id, nodeRevision: event.revision ?? plusOne(snapshot.nodeRevisions[event.id]), deleteCommandId: receipt.commandId })
      if (typeof original.parentId === 'string' && original.parentId) entry.restoredParents.add(original.parentId)
    } else if (event.type === 'deleteEdge') {
      const original = preEdges.get(event.id)
      if (original) entry.restoredEdges.set(event.id, original)
      const previous = snapshot.edgeRevisions[event.id]
      const revision = event.revision ?? (previous !== undefined ? plusOne(previous) : undefined)
      if (revision !== undefined) entry.inverse.push({ type: 'restoreEdge', edgeId: event.id, edgeRevision: revision, deleteCommandId: receipt.commandId })
    } else if (event.type === 'edgesReordered') {
      const oldIds = edges.filter(edge => edge.target === event.targetNodeId).map(edge => edge.id)
      entry.order.set(event.targetNodeId, event.edgeIds)
      entry.inverse.push({ type: 'reorderEdges', targetNodeId: event.targetNodeId, edgeIds: oldIds, expectedEdgeRevisions: event.edgeRevisions })
    }
  }
  for (const edge of createdEdges) {
    entry.incidentEdges.get(edge.source)?.push(edge.id)
    entry.incidentEdges.get(edge.target)?.push(edge.id)
  }
  return entry
}

/** Only own committed commands enter history. A peer's update is never replaced by an old canvas snapshot. */
export class NativeGraphHistory {
  private undo: Entry[] = []
  private redo: Entry[] = []
  private busy = false

  /**
   * @param direction The local history stack to inspect.
   * @returns Whether a confirmed entry exists and another history command is idle.
   */
  available(direction: HistoryDirection) {
    return !this.busy && this[direction].length > 0
  }

  /**
   * Keep the inverse of a confirmed local command against its original snapshot.
   * @param snapshot The confirmed graph immediately before the local command.
   * @param receipt The original actor's committed command result.
   */
  record(snapshot: CanvasSnapshot, receipt: CommitReceipt) {
    const entry = inverseEntry(snapshot, receipt)
    if (!entry.inverse.length) return
    this.undo = [...this.undo.slice(-49), entry]
    this.redo = []
  }

  /** Drop the current context's local history when it is revoked or closed. */
  clear() {
    this.undo = []
    this.redo = []
  }

  /**
   * Verify affected content and submit an atomic inverse, retaining the entry until confirmation.
   * @param runtime The owning writer, which flushes drafts and serializes commits.
   * @param direction The latest local undo or redo operation to apply.
   * @returns After the inverse is submitted or when no history entry exists.
   */
  async applyEntry(runtime: HistoryRuntime, direction: HistoryDirection) {
    if (this.busy) return
    this.busy = true
    try {
      await runtime.flush()
      const stack = this[direction]
      const entry = stack.at(-1)
      const snapshot = runtime.snapshot()
      if (!entry) return
      const { nodes, edges } = allCanvasItems(snapshot.graph)
      for (const [id, value] of entry.expectedNodes) {
        const now = nodes.find(node => node.id === id)
        if (!same(now, value)) throw new CollaborationError('HISTORY_CONFLICT', '节点已发生变化，请核对画布')
      }
      for (const [id, value] of entry.expectedEdges)
        if (
          !same(
            edges.find(edge => edge.id === id),
            value,
          )
        )
          throw conflict()
      for (const [id, ids] of entry.incidentEdges) {
        const current = edges
          .filter(edge => edge.source === id || edge.target === id)
          .map(edge => edge.id)
          .sort()
        if (!same(current, [...ids].sort())) throw new CollaborationError('HISTORY_CONFLICT', '关联连线已变化，请核对画布')
      }
      for (const [target, ids] of entry.order) {
        // A refreshed graph stores the two edge collections separately, even if the event interleaved them.
        const virtual = new Set(snapshot.graph.virtualEdges?.map(edge => edge.id))
        const expected = [...ids.filter(id => !virtual.has(id)), ...ids.filter(id => virtual.has(id))]
        if (
          !same(
            edges.filter(edge => edge.target === target).map(edge => edge.id),
            expected,
          )
        )
          throw conflict()
      }
      let operations = entry.inverse.map((op) => {
        if (op.type === 'deleteNode' || op.type === 'patchNode') return { ...op, nodeRevision: snapshot.nodeRevisions[op.nodeId] }
        if (op.type === 'deleteEdge') return { ...op, edgeRevision: snapshot.edgeRevisions[op.edgeId] }
        if (op.type === 'reorderEdges') return { ...op, expectedEdgeRevisions: Object.fromEntries(op.edgeIds.map(id => [id, snapshot.edgeRevisions[id]])) }
        return op
      })
      const touched = new Set(operations.flatMap(op => 'nodeId' in op ? [op.nodeId] : []))
      for (const edge of entry.restoredEdges.values()) {
        for (const id of [edge.source, edge.target]) {
          if (touched.has(id)) continue
          if (!nodes.some(node => node.id === id) || !snapshot.nodeRevisions[id]) throw conflict()
          operations.push({ type: 'patchNode', nodeId: id, nodeRevision: snapshot.nodeRevisions[id], patch: {}, removePaths: [] })
          touched.add(id)
        }
      }
      operations = protectEdgeEndpoints(snapshot, operations)
      // Restore original IDs before restoring connections, remove edges before deleting their nodes.
      const rank = (op: EditOperation) => ['restoreNode', 'patchNode', 'deleteEdge', 'deleteNode', 'restoreEdge', 'reorderEdges'].indexOf(op.type)
      operations.sort((a, b) => rank(a) - rank(b))
      const expectedNodeRevisions = groupRevisions(snapshot, operations)
      for (const parent of entry.restoredParents) {
        if (snapshot.nodeRevisions[parent] !== undefined) {
          for (const id of descendants(snapshot, parent)) expectedNodeRevisions[id] = snapshot.nodeRevisions[id]
          for (const op of operations) {
            if (op.type === 'patchNode' || op.type === 'deleteNode') expectedNodeRevisions[op.nodeId] = op.nodeRevision
            if (op.type === 'reorderEdges') expectedNodeRevisions[op.targetNodeId] = snapshot.nodeRevisions[op.targetNodeId]
          }
        }
      }
      const confirm = (receipt: CommitReceipt) => {
        if (this[direction] !== stack || stack.at(-1) !== entry) return
        const next = inverseEntry(snapshot, receipt)
        stack.pop()
        this[direction === 'undo' ? 'redo' : 'undo'].push(next)
      }
      await runtime.commit({ operations, expectedNodeRevisions, lockMode: 'ATOMIC_EPHEMERAL' }, confirm)
    } finally {
      this.busy = false
    }
  }
}
