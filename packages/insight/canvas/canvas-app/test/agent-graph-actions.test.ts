import { describe, expect, it } from 'vitest'
import { planGraphAction } from '../src/collaboration/graphActions'
import type { CanvasSnapshot, EditOperation } from '../src/collaboration/protocol'

function snapshot(): CanvasSnapshot {
  return {
    canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: '', collaborationMode: 'COLLAB', writeProtocol: 'COLLAB', collaborationVersion: '8',
    permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: {
      nodes: [
        { id: 'outer', type: 'group', position: { x: 100, y: 200 }, data: { title: '分组' } },
        { id: 'one', type: 'text', parentId: 'outer', position: { x: 10, y: 20 }, width: 400, height: 400, data: { title: '正文', value: 'hello', taskInfo: { status: 'success' } } },
        { id: 'upstream', type: 'text', position: { x: 0, y: 0 }, data: { title: '上游', value: 'source' } },
      ],
      edges: [{ id: 'edge', source: 'upstream', target: 'one', sourceHandle: 'text_source', targetHandle: 'text_target', data: { x: 1 } }],
      virtualNodes: [{ id: 'virtual', type: 'text', position: { x: 0, y: 0 }, data: { value: 'v' } }],
      virtualEdges: [{ id: 'virtual-edge', source: 'virtual', target: 'one', sourceHandle: 'text_source', targetHandle: 'text_target' }],
    },
    nodeRevisions: { outer: '1', one: '2', upstream: '3', virtual: '4' }, edgeRevisions: { edge: '5', 'virtual-edge': '6' },
  }
}

describe('native collaboration graph actions', () => {
  it('reorders only the selected inputs and checks the revisions of the full input list', () => {
    const state = snapshot()
    state.graph.edges.push({ id: 'second', source: 'outer', target: 'one' })
    state.edgeRevisions.second = '7'
    const action = { type: 'reorderInputs' as const, id: 'one', edgeIds: ['second', 'edge'] }
    expect(planGraphAction(state, action)).toEqual([{ type: 'reorderEdges', targetNodeId: 'one',
      edgeIds: ['second', 'edge', 'virtual-edge'], expectedEdgeRevisions: state.edgeRevisions }])
    for (const edgeIds of [['second', 'second'], ['missing'], ['virtual-edge', 'edge']])
      expect(() => planGraphAction(state, { ...action, edgeIds })).toThrow()
  })

  it('plans named movement and resize with the observed revision and validates geometry', () => {
    const state = snapshot()
    expect(planGraphAction(state, { type: 'move', positions: [{ id: 'one', x: 11, y: 22 }] })).toEqual([
      { type: 'patchNode', nodeId: 'one', nodeRevision: '2', patch: { position: { x: 11, y: 22 } }, removePaths: [] },
    ])
    expect(planGraphAction(state, { type: 'resize', id: 'one', x: 10, y: 20, width: 450, height: 420 })).toEqual([
      { type: 'patchNode', nodeId: 'one', nodeRevision: '2', patch: { width: 450, height: 420, measured: { width: 450, height: 420 } }, removePaths: [] },
    ])
    expect(() => planGraphAction(state, { type: 'resize', id: 'one', x: 0, y: 0, width: 0, height: 90 })).toThrow()
    expect(() => planGraphAction(state, { type: 'move', positions: [{ id: 'one', x: NaN, y: 0 }] })).toThrow()
  })

  it('rejects direct and indirect edits to a protected child without changing its original flags', () => {
    const state = snapshot()
    state.graph.nodes[1].editable = false
    expect(() => planGraphAction(state, { type: 'ungroup', id: 'outer' })).toThrow()
    expect(() => planGraphAction(state, { type: 'move', positions: [{ id: 'one', x: 11, y: 22 }] })).toThrow()
    expect(() => planGraphAction(state, { type: 'resize', id: 'one', x: 10, y: 20, width: 450, height: 420 })).toThrow()
    expect(state.graph.nodes[1]).toMatchObject({ editable: false, parentId: 'outer', position: { x: 10, y: 20 } })
  })

  it('copies a group and its descendants, keeps source revisions, and copies input links', () => {
    const ops = planGraphAction(snapshot(), { type: 'duplicate', ids: ['outer'], offset: { x: 50, y: 60 } })
    const groups = ops.filter((op): op is Extract<EditOperation, { type: 'createNode' }> => op.type === 'createNode')
    const group = groups.find(op => op.copyFrom?.nodeId === 'outer')!
    const child = groups.find(op => op.copyFrom?.nodeId === 'one')!
    expect(group.position).toEqual({ x: 150, y: 260 })
    expect(child.position).toEqual({ x: 10, y: 20 })
    expect(child.extra?.parentId).toBe(group.nodeId)
    expect(child.copyFrom?.nodeRevision).toBe('2')
    expect(child.data).toEqual({ title: '正文-副本', value: 'hello' })
    expect(ops.filter(op => op.type === 'createEdge')).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceNodeId: 'upstream', targetNodeId: child.nodeId, sourceHandle: 'text_source' }),
      expect.objectContaining({ sourceNodeId: 'virtual', targetNodeId: child.nodeId, virtual: true }),
    ]))
  })

  it('keeps supported copy protections and refuses unsupported extensions', () => {
    const state = snapshot()
    state.graph.nodes[0].data.ungroupable = false
    state.graph.nodes[0].data.interruptible = false
    state.graph.nodes[1].data.modelParamsReadOnly = true
    const ops = planGraphAction(state, { type: 'duplicate', ids: ['outer'], offset: { x: 10, y: 10 } })
    expect(ops).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'createNode', data: expect.objectContaining({ ungroupable: false, interruptible: false }) }),
      expect.objectContaining({ type: 'createNode', data: expect.objectContaining({ modelParamsReadOnly: true }) }),
    ]))
    state.graph.nodes[1].data.futureSetting = { option: 1 }
    expect(() => planGraphAction(state, { type: 'duplicate', ids: ['outer'], offset: { x: 10, y: 10 } })).toThrow('无法安全复制')
    delete state.graph.nodes[1].data.futureSetting
    state.graph.nodes[1].type = 'audio'
    expect(() => planGraphAction(state, { type: 'duplicate', ids: ['outer'], offset: { x: 10, y: 10 } })).toThrow('参数保护')
  })

  it('copies a child outside its group at its absolute position', () => {
    const [op] = planGraphAction(snapshot(), { type: 'duplicate', ids: ['one'], offset: { x: 5, y: 6 } })
    expect(op).toMatchObject({ type: 'createNode', position: { x: 115, y: 226 } })
    if (op.type !== 'createNode') throw new Error('expected node')
    expect(op.extra?.parentId).toBeUndefined()
  })

  it('checks every incident edge revision when deleting a group and its descendants', () => {
    const ops = planGraphAction(snapshot(), { type: 'delete', ids: ['outer'], edgeIds: ['edge'] })
    expect(ops).toEqual([
      { type: 'deleteNode', nodeId: 'outer', nodeRevision: '1', expectedEdgeRevisions: {} },
      { type: 'deleteNode', nodeId: 'one', nodeRevision: '2', expectedEdgeRevisions: { edge: '5', 'virtual-edge': '6' } },
    ])
    const changed = snapshot(); delete changed.edgeRevisions.edge
    expect(() => planGraphAction(changed, { type: 'delete', ids: ['one'], edgeIds: [] })).toThrow()
  })

  it('rejects deletion and copying when any descendant or attached edge is protected or running', () => {
    for (const protection of ['protected', 'running', 'edge'] as const) {
      const state = snapshot()
      if (protection === 'protected') state.graph.nodes[1].deletable = false
      if (protection === 'running') state.graph.nodes[1].data.taskInfo = { status: 'running' }
      if (protection === 'edge') state.graph.edges[0].deletable = false
      expect(() => planGraphAction(state, { type: 'delete', ids: ['outer'], edgeIds: [] })).toThrow()
      expect(() => planGraphAction(state, { type: 'duplicate', ids: ['outer'], offset: { x: 10, y: 10 } })).toThrow()
      if (protection === 'edge') expect(() => planGraphAction(state, { type: 'delete', ids: [], edgeIds: ['edge'] })).toThrow()
    }
  })

  it('refuses to copy bound editor projects even when nested inside a selected group', () => {
    for (const type of ['imageEditorTool', 'videoEditorTool', 'directorDeskTool', 'videoProcessTool']) {
      const state = snapshot()
      state.graph.nodes[1].type = type
      expect(() => planGraphAction(state, { type: 'duplicate', ids: ['outer'], offset: { x: 10, y: 10 } })).toThrow('独立编辑工程')
    }
  })

  it('applies native resizer type, minimum and aspect ratio restrictions', () => {
    const state = snapshot()
    expect(() => planGraphAction(state, { type: 'resize', id: 'outer', x: 0, y: 0, width: 400, height: 400 })).toThrow()
    expect(() => planGraphAction(state, { type: 'resize', id: 'one', x: 0, y: 0, width: 399, height: 400 })).toThrow()
    const media = state.graph.nodes[1]; media.type = 'image'; media.width = 400; media.height = 200
    expect(() => planGraphAction(state, { type: 'resize', id: 'one', x: 0, y: 0, width: 600, height: 400 })).toThrow()
    expect(planGraphAction(state, { type: 'resize', id: 'one', x: 10, y: 20, width: 600, height: 300 })).toEqual([
      expect.objectContaining({ patch: expect.objectContaining({ measured: { width: 600, height: 300 }, data: { dimensionMeta: { sourceValue: 'hello', status: 'valid', mode: 'manual' } } }) }),
    ])
    media.data.dimensionMeta = { status: 'pending' }
    expect(() => planGraphAction(state, { type: 'resize', id: 'one', x: 0, y: 0, width: 600, height: 300 })).toThrow()
  })

  it('rejects self-connections and duplicates, and marks virtual links', () => {
    const state = snapshot()
    expect(() => planGraphAction(state, { type: 'connect', source: 'one', target: 'one', sourceHandle: 'text_source', targetHandle: 'text_target' })).toThrow()
    expect(() => planGraphAction(state, { type: 'connect', source: 'upstream', target: 'one', sourceHandle: 'text_source', targetHandle: 'text_target' })).toThrow()
    expect(planGraphAction(state, { type: 'connect', source: 'one', target: 'virtual', sourceHandle: 'text_source', targetHandle: 'text_target' })).toEqual([
      expect.objectContaining({ type: 'createEdge', sourceNodeId: 'one', targetNodeId: 'virtual', virtual: true }),
    ])
    expect(planGraphAction(state, { type: 'connect', source: 'one', target: 'virtual' })).toEqual([
      expect.objectContaining({ type: 'createEdge', sourceHandle: 'text_source', targetHandle: 'text_target' }),
    ])
  })
})
