import { describe, expect, it } from 'vitest'
import { configureTool, createToolNode, editableTool, isCanvasToolType, type ModelCatalog } from '../src/collaboration/nativeMedia'
import type { CanvasNode, CanvasSnapshot, JsonObject } from '../src/collaboration/protocol'

const snapshot = (nodes: CanvasNode[] = []): CanvasSnapshot => ({
  canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: '', collaborationMode: 'COLLAB',
  collaborationVersion: '8', writeProtocol: 'COLLAB', permissions: { canRead: true, canEdit: true, canExecute: true },
  graph: { nodes, edges: [] }, nodeRevisions: Object.fromEntries(nodes.map(node => [node.id, '3'])), edgeRevisions: {},
})
const catalog = { modelsMap: {}, modelNodePermission: null } as ModelCatalog
const storyboard = (): CanvasNode => ({ id: 'board', type: 'storyboardTool', position: { x: 0, y: 0 }, data: {
  title: '分镜1', table: { columns: [{ field: 'c_1', title: '场景', width: 200 }], rowsHeight: [200],
    data: [{ c_1: { type: 'text', value: '原内容' } }] }, extra: '保留', taskInfo: { status: 'success', taskId: '9' },
} })

describe('shared baseline tools', () => {
  it.each(['videoProcessTool', 'videoEditorTool', 'directorDeskTool', 'storyboardTool'])('creates %s with baseline defaults and no runtime fields', (type) => {
    const operation = createToolNode(snapshot(), { type: 'createTool', nodeType: type, position: { x: 1, y: 2 }, nodeId: 'tool' }, catalog)
    expect(operation).toMatchObject({ type: 'createNode', nodeId: 'tool', nodeType: type, position: { x: 1, y: 2 }, data: { title: expect.any(String), params: expect.any(Object) } })
    if (operation.type !== 'createNode') throw new Error('expected create operation')
    expect(operation.data).not.toHaveProperty('taskInfo')
    expect(operation.data).not.toHaveProperty('product')
    if (type === 'storyboardTool') expect(operation.data.table).toMatchObject({ columns: expect.any(Array), data: expect.any(Array) })
  })

  it('checks tool type, identifier and position before creating', () => {
    expect(isCanvasToolType('gridCrop')).toBe(false)
    expect(() => createToolNode(snapshot(), { type: 'createTool', nodeType: 'alien', position: { x: 0, y: 0 } }, catalog)).toThrow()
    expect(() => createToolNode(snapshot(), { type: 'createTool', nodeType: 'poseTool', position: { x: NaN, y: 0 } }, catalog)).toThrow()
    expect(() => createToolNode(snapshot([storyboard()]), { type: 'createTool', nodeType: 'poseTool', position: { x: 0, y: 0 }, nodeId: 'board' }, catalog)).toThrow()
  })

  it('writes only the changed title and whole storyboard table at the confirmed revision', () => {
    const node = storyboard(), state = snapshot([node]), table = structuredClone(node.data.table) as JsonObject
    expect(Array.isArray(table.data)).toBe(true)
    table.data = [{ c_1: { type: 'text', value: '新内容' } }]
    expect(configureTool(state, { type: 'configureTool', id: 'board', title: '分镜2', table })).toEqual([
      { type: 'patchNode', nodeId: 'board', nodeRevision: '3', patch: { data: { title: '分镜2', table } }, removePaths: [] },
    ])
    expect(node.data).toMatchObject({ extra: '保留', taskInfo: { taskId: '9' } })
    expect(configureTool(state, { type: 'configureTool', id: 'board', title: '分镜1' })).toEqual([])
  })

  it('rejects protected or running tools and unsupported or oversized tables', () => {
    const node = storyboard(), state = snapshot([node])
    expect(() => configureTool(state, { type: 'configureTool', id: 'board', table: { columns: Array(100).fill({}), data: [] } })).toThrow()
    const table = structuredClone(node.data.table) as JsonObject
    table.rowsHeight = []
    expect(() => configureTool(state, { type: 'configureTool', id: 'board', table })).toThrow('分镜表格无效')
    node.type = 'imageEditorTool'
    expect(() => configureTool(state, { type: 'configureTool', id: 'board', table: { columns: [], data: [] } })).toThrow()
    node.editable = false
    expect(() => editableTool(state, 'board')).toThrow()
    node.editable = true; node.data.taskInfo = { status: 'running' }
    expect(() => editableTool(state, 'board')).toThrow()
  })
})
