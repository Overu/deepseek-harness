import { describe, expect, it } from 'vitest'
import { groupRevisions } from '../src/collaboration/graph'
import { planGraphAction } from '../src/collaboration/graphActions'
import type { CanvasSnapshot, EditOperation } from '../src/collaboration/protocol'

function graph(): CanvasSnapshot {
  return {
    canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: '', collaborationMode: 'COLLAB', writeProtocol: 'COLLAB', collaborationVersion: '8',
    permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: { nodes: [
      { id: 'outer', type: 'group', position: { x: 100, y: 200 }, data: { title: '外组' } },
      { id: 'inner', type: 'group', position: { x: 10, y: 20 }, parentId: 'outer', extent: 'parent', data: { title: '内组' } },
      { id: 'first', type: 'text', position: { x: 5, y: 6 }, parentId: 'inner', extent: 'parent', measured: { width: 400, height: 400 }, data: { title: '文本1', value: 'a' } },
      { id: 'second', type: 'text', position: { x: 450, y: 6 }, parentId: 'inner', extent: 'parent', measured: { width: 400, height: 400 }, data: { title: '文本2', value: 'b' } },
      { id: 'third', type: 'text', position: { x: 1000, y: 500 }, measured: { width: 400, height: 400 }, data: { title: '文本3', value: 'c' } },
    ], edges: [{ id: 'link', source: 'first', target: 'second' }], virtualNodes: [{ id: 'virtual', type: 'text', position: { x: 1800, y: 500 }, data: { title: '虚拟' } }], virtualEdges: [] },
    nodeRevisions: { outer: '1', inner: '2', first: '3', second: '4', third: '5', virtual: '6' }, edgeRevisions: { link: '1' },
  }
}
const patch = (ops: EditOperation[], id: string) => ops.find(item => item.type === 'patchNode' && item.nodeId === id)

describe('collaborative grouping and layout', () => {
  it('groups root and virtual nodes with native bounds and preserves their canvas positions', () => {
    const state = graph()
    const ops = planGraphAction(state, { type: 'group', ids: ['third', 'virtual'] })
    expect(ops[0]).toMatchObject({ type: 'createNode', nodeType: 'group', position: { x: 950, y: 450 }, data: { title: '组' } })
    if (ops[0].type !== 'createNode') throw new Error('expected group')
    expect(patch(ops, 'third')).toMatchObject({ patch: { parentId: ops[0].nodeId, extent: 'parent', position: { x: 50, y: 50 } } })
    expect(patch(ops, 'virtual')).toMatchObject({ patch: { parentId: ops[0].nodeId, position: { x: 850, y: 50 } } })
    expect(groupRevisions(state, ops)).toEqual({ third: '5', virtual: '6' })
  })
  it('regroups one nested child and preserves the position and edges of its unselected sibling', () => {
    const state = graph()
    const ops = planGraphAction(state, { type: 'group', ids: ['first', 'third'] })
    expect(ops[0]).toMatchObject({ type: 'createNode', position: { x: 65, y: 176 } })
    if (ops[0].type !== 'createNode') throw new Error('expected group')
    expect(patch(ops, 'first')).toMatchObject({ patch: { parentId: ops[0].nodeId, position: { x: 50, y: 50 } } })
    expect(patch(ops, 'second')).toMatchObject({ patch: { position: { x: 560, y: 226 } }, removePaths: ['/parentId', '/extent'] })
    expect(ops.at(-1)).toMatchObject({ type: 'deleteNode', nodeId: 'inner' })
    expect(ops.every(op => op.type !== 'deleteEdge')).toBe(true)
    expect(groupRevisions(state, ops)).toEqual(expect.objectContaining({ outer: '1', inner: '2', first: '3', second: '4', third: '5' }))
  })
  it('ungroups a nested group, preserves absolute coordinates, and checks all descendants', () => {
    const state = graph()
    const ops = planGraphAction(state, { type: 'ungroup', id: 'inner' })
    expect(ops).toEqual([
      { type: 'patchNode', nodeId: 'first', nodeRevision: '3', patch: { position: { x: 115, y: 226 } }, removePaths: ['/parentId', '/extent'] },
      { type: 'patchNode', nodeId: 'second', nodeRevision: '4', patch: { position: { x: 560, y: 226 } }, removePaths: ['/parentId', '/extent'] },
      { type: 'deleteNode', nodeId: 'inner', nodeRevision: '2', expectedEdgeRevisions: {} },
    ])
    expect(groupRevisions(state, ops)).toEqual(expect.objectContaining({ outer: '1', inner: '2', first: '3', second: '4' }))
  })
  it('rejects protected groups, connected group nodes and parent-child selections', () => {
    const state = graph()
    state.graph.nodes[1].data.ungroupable = false
    expect(() => planGraphAction(state, { type: 'ungroup', id: 'inner' })).toThrow()
    expect(() => planGraphAction(state, { type: 'group', ids: ['first', 'third'] })).toThrow()
    state.graph.nodes[1].data.ungroupable = true
    state.graph.edges.push({ id: 'group-link', source: 'inner', target: 'third' })
    expect(() => planGraphAction(state, { type: 'ungroup', id: 'inner' })).toThrow()
    expect(() => planGraphAction(state, { type: 'group', ids: ['inner', 'first'] })).toThrow()
  })
  it('uses the baseline layout and expands a selection to the full group', () => {
    const state = graph()
    const ops = planGraphAction(state, { type: 'layout', ids: ['first', 'second'], mode: 'vertical' })
    expect(ops.some(op => op.type === 'patchNode' && op.nodeId === 'inner')).toBe(true)
    expect(ops.some(op => op.type === 'patchNode' && op.nodeId === 'second')).toBe(true)
    expect(ops.every(op => op.type === 'patchNode')).toBe(true)
    state.graph.nodes[3].draggable = false
    expect(() => planGraphAction(state, { type: 'layout', ids: ['first', 'second'], mode: 'vertical' })).toThrow()
  })
  it('validates names and edits only the title of an existing nested group', () => {
    const state = graph()
    expect(planGraphAction(state, { type: 'renameGroup', id: 'inner', title: '  新名称  ' })).toEqual([
      { type: 'patchNode', nodeId: 'inner', nodeRevision: '2', patch: { data: { title: '新名称' } }, removePaths: [] },
    ])
    expect(() => planGraphAction(state, { type: 'renameGroup', id: 'inner', title: '文本1' })).toThrow()
    expect(() => planGraphAction(state, { type: 'renameGroup', id: 'inner', title: '  ' })).toThrow()
    state.graph.nodes[1].editable = false
    expect(() => planGraphAction(state, { type: 'renameGroup', id: 'inner', title: '新名称' })).toThrow()
  })
})

it('does not interpret a legacy empty parent as an existing group', () => {
  const state = graph()
  state.graph.nodes[4].parentId = ''
  const op: EditOperation = { type: 'patchNode', nodeId: 'third', nodeRevision: '5', patch: { parentId: '' }, removePaths: [] }
  expect(groupRevisions(state, [op])).toEqual({})
})
