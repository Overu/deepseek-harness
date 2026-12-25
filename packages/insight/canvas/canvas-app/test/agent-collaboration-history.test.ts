import { expect, it, vi } from 'vitest'
import { NativeGraphHistory } from '../src/collaboration/nativeHistory'
import type { CanvasNode, CanvasSnapshot, CommitReceipt, CommittedOperation, EditOperation } from '../src/collaboration/protocol'

const node = (id = 'a', data: CanvasNode['data'] = { title: '节点', value: '原文' }): CanvasNode => ({ id, type: 'text', position: { x: 0, y: 0 }, data })
const snapshot = (nodes: CanvasNode[] = [node()]): CanvasSnapshot => ({
  canvasId: '102395', actorUserId: '1', ownerUserId: '1', isOwner: true, name: '测试',
  collaborationMode: 'COLLAB', writeProtocol: 'COLLAB', collaborationActive: true, collaborationVersion: '1',
  permissions: { canRead: true, canEdit: true, canExecute: false },
  graph: { nodes, edges: [] }, nodeRevisions: Object.fromEntries(nodes.map(n => [n.id, '1'])), edgeRevisions: {},
})
const receipt = (operations: CommittedOperation[], commandId = 'own-command', committedVersion = '2'): CommitReceipt => ({
  commandId, committedVersion, eventId: 'event', status: 'COMMITTED', releasedNodeIds: [], nodeRevisions: {}, operations,
})
const upsert = (value: CanvasNode, revision = '2'): CommittedOperation => ({ type: 'upsertNode', id: value.id, value, revision, sortOrder: 0 })
function fixture(before = snapshot(), changed = node('a', { title: '节点', value: '修改' }), result = receipt([upsert(changed)])) {
  const history = new NativeGraphHistory()
  history.record(before, result)
  const current = snapshot([structuredClone(changed)]); current.collaborationVersion = '2'; current.nodeRevisions.a = '2'
  const commit = vi.fn<Parameters<NativeGraphHistory['applyEntry']>[0]['commit']>().mockResolvedValue(undefined)
  const flush = vi.fn().mockResolvedValue(undefined)
  const runtime = { snapshot: () => current, commit, flush }
  return { history, current, commit, flush, runtime, before }
}
const operations = (f: ReturnType<typeof fixture>): EditOperation[] => f.commit.mock.calls[0][0].operations

it('undoes only the changed fields and keeps the entry until its receipt is confirmed', async () => {
  const f = fixture()
  await f.history.applyEntry(f.runtime, 'undo')
  expect(operations(f)).toEqual([{ type: 'patchNode', nodeId: 'a', nodeRevision: '2', patch: { data: { value: '原文' } }, removePaths: [] }])
  expect(f.commit.mock.calls[0][0].lockMode).toBe('ATOMIC_EPHEMERAL')
  expect(f.history.available('undo')).toBe(true)
  expect(f.history.available('redo')).toBe(false)
  f.commit.mock.calls[0][1](receipt([upsert(node(), '3')], 'undo-command', '3'))
  expect(f.history.available('undo')).toBe(false)
  expect(f.history.available('redo')).toBe(true)
  f.current.graph.nodes = [node()]; f.current.nodeRevisions.a = '3'
  await f.history.applyEntry(f.runtime, 'redo')
  expect(f.commit.mock.calls[1][0].operations).toEqual([{ type: 'patchNode', nodeId: 'a', nodeRevision: '3', patch: { data: { value: '修改' } }, removePaths: [] }])
})

it('does not submit an inverse after another editor changes the affected node', async () => {
  const f = fixture()
  f.current.graph.nodes[0].data.value = '其他人的内容'
  await expect(f.history.applyEntry(f.runtime, 'undo')).rejects.toMatchObject({ code: 'HISTORY_CONFLICT' })
  expect(f.commit).not.toHaveBeenCalled()
  expect(f.history.available('undo')).toBe(true)
})

it.each(['manual', 'auto'])('retains redo if a restored legacy image receives a separate %s size edit', async (mode) => {
  const value = 'https://example.test/legacy.png'
  const image = { ...node('a', { value, type: 'upload' }), type: 'image' }
  const f = fixture(snapshot([image]), image, receipt([{ type: 'deleteNode', id: 'a', revision: '2' }]))
  f.current.graph.nodes = []
  f.current.nodeRevisions = {}
  await f.history.applyEntry(f.runtime, 'undo')
  f.commit.mock.calls[0][1](receipt([upsert(image, '3')], 'restore', '3'))
  f.current.graph.nodes = [{ ...image, width: 800, height: 400, measured: { width: 800, height: 400 },
    data: { ...image.data, dimensionMeta: { mode, sourceValue: value, status: 'valid' } } }]
  f.current.nodeRevisions.a = '4'
  await expect(f.history.applyEntry(f.runtime, 'redo')).rejects.toMatchObject({ code: 'HISTORY_CONFLICT' })
  expect(f.commit).toHaveBeenCalledTimes(1)
  expect(f.history.available('redo')).toBe(true)
})

it('accepts a newer version that changed only an unrelated node', async () => {
  const f = fixture()
  f.current.collaborationVersion = '400'; f.current.graph.nodes.push(node('unrelated'))
  await f.history.applyEntry(f.runtime, 'undo')
  expect(operations(f).every(op => !('nodeId' in op) || op.nodeId === 'a')).toBe(true)
})

it('uses current revisions when unchanged content was read again', async () => {
  const f = fixture(); f.current.nodeRevisions.a = '81'
  await f.history.applyEntry(f.runtime, 'undo')
  expect(operations(f)[0]).toMatchObject({ nodeRevision: '81' })
})

it('flushes drafts before selecting the latest confirmed entry', async () => {
  const f = fixture()
  f.flush.mockImplementation(async () => {
    const before = structuredClone(f.current)
    const next = node('a', { title: '节点', value: '最新草稿' })
    f.history.record(before, receipt([upsert(next, '3')], 'draft', '3'))
    f.current.graph.nodes = [next]; f.current.nodeRevisions.a = '3'
  })
  await f.history.applyEntry(f.runtime, 'undo')
  expect(operations(f)[0]).toMatchObject({ patch: { data: { value: '修改' } }, nodeRevision: '3' })
})

it('retains history when a conflicted draft cannot be flushed', async () => {
  const f = fixture(); f.flush.mockRejectedValue({ code: 'EDITOR_BUSY' })
  await expect(f.history.applyEntry(f.runtime, 'undo')).rejects.toMatchObject({ code: 'EDITOR_BUSY' })
  expect(f.commit).not.toHaveBeenCalled(); expect(f.history.available('undo')).toBe(true)
})

it('removes fields introduced by a command using JSON pointer escapes', async () => {
  const f = fixture(snapshot([node('a', { params: { unchanged: 1 } })]), node('a', { params: { unchanged: 1, 'a/b~': 2 } }))
  await f.history.applyEntry(f.runtime, 'undo')
  expect(operations(f)[0]).toMatchObject({ patch: {}, removePaths: ['/data/params/a~1b~0'] })
})

it('restores deleted nodes from the original server command and tombstone revision', async () => {
  const f = fixture(snapshot(), node(), receipt([{ type: 'deleteNode', id: 'a', revision: '2' }]))
  f.current.graph.nodes = []; f.current.nodeRevisions = {}
  await f.history.applyEntry(f.runtime, 'undo')
  expect(operations(f)).toEqual([{ type: 'restoreNode', nodeId: 'a', nodeRevision: '2', deleteCommandId: 'own-command' }])
})

it('guards existing endpoints before restoring an edge from its original command', async () => {
  const before = snapshot([node(), node('b')])
  before.graph.edges = [{ id: 'edge', source: 'a', target: 'b' }]; before.edgeRevisions.edge = '4'
  const f = fixture(before, node(), receipt([{ type: 'deleteEdge', id: 'edge', revision: '5' }]))
  f.current.graph.nodes.push(node('b')); f.current.nodeRevisions.b = '1'
  await f.history.applyEntry(f.runtime, 'undo')
  expect(operations(f)).toEqual([
    { type: 'patchNode', nodeId: 'a', nodeRevision: '2', patch: {}, removePaths: [] },
    { type: 'patchNode', nodeId: 'b', nodeRevision: '1', patch: {}, removePaths: [] },
    { type: 'restoreEdge', edgeId: 'edge', edgeRevision: '5', deleteCommandId: 'own-command' },
  ])
})

it('refuses to restore an edge whose existing endpoint has disappeared', async () => {
  const before = snapshot([node(), node('b')]); before.graph.edges = [{ id: 'e', source: 'a', target: 'b' }]; before.edgeRevisions.e = '1'
  const f = fixture(before, node(), receipt([{ type: 'deleteEdge', id: 'e', revision: '2' }]))
  await expect(f.history.applyEntry(f.runtime, 'undo')).rejects.toMatchObject({ code: 'HISTORY_CONFLICT' })
  expect(f.commit).not.toHaveBeenCalled()
})

it('does not remove a newly created node after a peer attaches another edge', async () => {
  const f = fixture(snapshot([]), node(), receipt([upsert(node(), '1')]))
  f.current.graph.edges = [{ id: 'remote-edge', source: 'a', target: 'peer' }]
  await expect(f.history.applyEntry(f.runtime, 'undo')).rejects.toMatchObject({ code: 'HISTORY_CONFLICT' })
  expect(f.commit).not.toHaveBeenCalled()
})

it('restores nodes before their edges and keeps virtual item IDs', async () => {
  const before = snapshot([node('a')]); before.graph.virtualNodes = [node('v')]; before.nodeRevisions.v = '8'
  before.graph.virtualEdges = [{ id: 'virtual-edge', source: 'a', target: 'v' }]; before.edgeRevisions['virtual-edge'] = '9'
  const f = fixture(before, node(), receipt([{ type: 'deleteEdge', id: 'virtual-edge', revision: '10' }, { type: 'deleteNode', id: 'v', revision: '9' }]))
  await f.history.applyEntry(f.runtime, 'undo')
  expect(operations(f).filter(op => op.type.startsWith('restore'))).toEqual([
    { type: 'restoreNode', nodeId: 'v', nodeRevision: '9', deleteCommandId: 'own-command' },
    { type: 'restoreEdge', edgeId: 'virtual-edge', edgeRevision: '10', deleteCommandId: 'own-command' },
  ])
})

it('requests server media restoration without posting protected result fields', async () => {
  const previous = { ...node('a', { value: 'https://example.test/old.png', product: { result: 'old' }, taskInfo: { id: 1 }, params: { prompt: 'old' } }), type: 'image' }
  const next = { ...previous, data: { ...previous.data, value: 'https://example.test/new.png', product: { result: 'new' }, taskInfo: { id: 2 }, params: { prompt: 'new' } } }
  const f = fixture(snapshot([previous]), next)
  await f.history.applyEntry(f.runtime, 'undo')
  expect(operations(f)).toEqual([{ type: 'patchNode', nodeId: 'a', nodeRevision: '2', patch: { data: { value: 'https://example.test/old.png', params: { prompt: 'old' } } }, removePaths: [], undoMediaCommandId: 'own-command' }])
})

it('retains the stack after lock rejection and retries the same inverse against a fresh revision', async () => {
  const f = fixture(); f.commit.mockRejectedValueOnce({ code: 'NODE_LOCKED' })
  await expect(f.history.applyEntry(f.runtime, 'undo')).rejects.toMatchObject({ code: 'NODE_LOCKED' })
  f.current.nodeRevisions.a = '7'; await f.history.applyEntry(f.runtime, 'undo')
  expect(f.commit.mock.calls[1][0].operations[0]).toMatchObject({ nodeRevision: '7' })
})

it('ignores an empty command receipt and clears redo after a new confirmed edit', async () => {
  const f = fixture()
  await f.history.applyEntry(f.runtime, 'undo')
  f.commit.mock.calls[0][1](receipt([upsert(node(), '3')]))
  f.history.record(snapshot(), receipt([])); expect(f.history.available('redo')).toBe(true)
  f.history.record(snapshot(), receipt([upsert(node('a', { value: 'new command' }))]))
  expect(f.history.available('redo')).toBe(false); expect(f.history.available('undo')).toBe(true)
})

it('blocks concurrent history while awaiting a command and releases the guard on failure', async () => {
  const f = fixture(); let reject!: (reason: unknown) => void
  f.commit.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
  const first = f.history.applyEntry(f.runtime, 'undo')
  await vi.waitFor(() => expect(f.commit).toHaveBeenCalledOnce())
  expect(f.history.available('undo')).toBe(false)
  await f.history.applyEntry(f.runtime, 'undo'); expect(f.commit).toHaveBeenCalledOnce()
  reject({ code: 'TRANSPORT_UNAVAILABLE' }); await expect(first).rejects.toMatchObject({ code: 'TRANSPORT_UNAVAILABLE' })
  expect(f.history.available('undo')).toBe(true)
})

it('keeps cleared history empty when an older command is confirmed later', async () => {
  const f = fixture()
  await f.history.applyEntry(f.runtime, 'undo')
  f.history.clear()
  f.commit.mock.calls[0][1](receipt([upsert(node(), '3')], 'delayed-confirm', '3'))
  expect(f.history.available('undo')).toBe(false)
  expect(f.history.available('redo')).toBe(false)
})

it('includes reordered targets in the closure when restoring a child to an existing group', async () => {
  const parent: CanvasNode = { ...node('parent'), type: 'group' }
  const child: CanvasNode = { ...node('child'), parentId: 'parent' }
  const target = node('target')
  const source = node('source')
  const before = snapshot([parent, child, target, source])
  before.graph.edges = [{ id: 'e1', source: 'source', target: 'target' }, { id: 'e2', source: 'child', target: 'target' }]
  before.edgeRevisions = { e1: '1', e2: '1' }
  const history = new NativeGraphHistory()
  history.record(before, receipt([{ type: 'deleteNode', id: 'child', revision: '2' },
    { type: 'deleteEdge', id: 'e2', revision: '2' },
    { type: 'edgesReordered', targetNodeId: 'target', edgeIds: ['e1'], edgeRevisions: { e1: '1' } }]))
  const current = snapshot([parent, target, source])
  current.graph.edges = [{ id: 'e1', source: 'source', target: 'target' }]; current.edgeRevisions = { e1: '1' }
  const commit = vi.fn<Parameters<NativeGraphHistory['applyEntry']>[0]['commit']>().mockResolvedValue(undefined)
  await history.applyEntry({ snapshot: () => current, commit, flush: async () => {} }, 'undo')
  expect(commit.mock.calls[0][0].expectedNodeRevisions).toEqual(expect.objectContaining({ parent: '1', target: '1' }))
})
