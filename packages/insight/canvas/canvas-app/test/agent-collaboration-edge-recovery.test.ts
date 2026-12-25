import { expect, it, vi } from 'vitest'
import { CollaborationModel } from '../src/collaboration/model'
import { CanvasRecovery } from '../src/collaboration/recovery'
import type { CanvasSnapshot } from '../src/collaboration/protocol'

it.each(['edges', 'virtualEdges'] as const)('reads restored %s in server order even with holes in sort keys', async (collection) => {
  const edges = ['a', 'b', 'c'].map(id => ({ id, source: id, target: 'video' }))
  const latest: CanvasSnapshot = {
    canvasId: '9', actorUserId: '1', ownerUserId: '1', isOwner: true, name: '',
    collaborationMode: 'COLLAB', collaborationVersion: '10', writeProtocol: 'COLLAB',
    permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: { nodes: [], edges: [], [collection]: edges },
    nodeRevisions: {}, edgeRevisions: { a: '0', b: '2', c: '0' },
  }
  const model = new CollaborationModel()
  model.installSnapshot({ ...latest, collaborationVersion: '8' })
  expect(model.committed('9', [{ type: 'deleteEdge', id: 'b' }])).toBe(true)
  const read = vi.fn(async () => latest)
  const recovery = new CanvasRecovery({ read, locks: async () => ({ locks: [] }) }, model)
  const pending = recovery.event({ type: 'canvas.committed', canvasId: '9', payload: {
    committedVersion: '10', operations: [{ type: 'upsertEdge', id: 'b', virtual: collection === 'virtualEdges',
      revision: '2', sortOrder: 79, value: edges[1] }],
  } })
  expect(model.getSnapshot().sync).toBe('recovering')
  expect(model.getSnapshot().snapshot?.graph[collection]?.map(edge => edge.id)).toEqual(['a', 'c'])
  await pending
  expect(read).toHaveBeenCalledWith('10')
  expect(model.getSnapshot().snapshot?.graph[collection]?.map(edge => edge.id)).toEqual(['a', 'b', 'c'])
  expect(model.getSnapshot().sync).toBe('ready')
  recovery.dispose()
})
