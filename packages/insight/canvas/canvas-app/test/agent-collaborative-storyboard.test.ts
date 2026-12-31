// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Node } from '@xyflow/react'
import type { CollaborationView } from '../src/collaboration/view'
import type { TableProtocol } from '@/components/canvasFlow/customNode/tool/storyboard/types'

const binding = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: binding.get }))
vi.mock('@xyflow/react', () => ({ NodeToolbar: ({ isVisible, children }: { isVisible: boolean; children: ReactNode }) => isVisible ? children : null, Position: { Top: 'top' }, useReactFlow: () => ({ screenToFlowPosition: (point: unknown) => point }) }))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? createElement('div', { role: 'dialog' }, children) : null,
  DialogContent: ({ children }: { children: ReactNode }) => children,
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
}))
vi.mock('../legacy/src/components/canvasFlow/utils/toolUtil', () => ({ default: { parseAspectRatio: (value: string) => { const [w, h] = value.split(':').map(Number); return { w, h } } } }))
vi.mock('@/components/canvasFlow/settings/setting', () => ({ default: { defaultStoryboardTable: {} } }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (select: (state: object) => unknown) => select({ modelsMap: {}, modelNodePermission: {} }) }))
vi.mock('../legacy/src/components/canvasFlow/customNode/tool/storyboard/StoryboardGenerateParamBar', () => ({ default: () => null }))
vi.mock('../legacy/src/components/canvasFlow/customNode/tool/storyboard/CollaborativeStoryboardPrompt', () => ({ CollaborativeStoryboardPrompt: () => null }))
vi.mock('../legacy/src/components/canvasFlow/customNode/tool/storyboard/StoryboardMaterialDialog', () => ({ StoryboardMaterialDialog: () => null }))
vi.mock('../legacy/src/components/canvasFlow/customNode/tool/storyboard/excelExport', () => ({ exportTableToExcel: vi.fn(async () => {}) }))
vi.mock('../legacy/src/components/canvasFlow/customNode/tool/storyboard/composeGrid', () => ({
  canComposeStoryboardGrid: (table: TableProtocol) => table.data.some(row => Object.values(row).some(cell => cell.type === 'image')),
  composeStoryboardGridToFile: vi.fn(async () => new File(['grid'], 'grid.png', { type: 'image/png' })),
}))
vi.mock('../src/collaboration/NativeToolRunControl', () => ({ NativeToolRunControl: ({ disabled, open }: { disabled: boolean; open(): Promise<unknown> }) =>
  createElement('button', { disabled, onClick: () => void open() }, '试算') }))
vi.mock('../legacy/src/components/canvasFlow/utils/mediaNodeModelUtil', () => ({ creareDefaultParamsV2: () => ({ model: 'test' }) }))
vi.mock('../legacy/src/components/canvasFlow/customNode/tool/storyboard/storyboardBatchGenerate', () => ({
  findSelectedRowsMissingText: () => [], selectedRowsHaveImage: () => false,
}))
vi.mock('../legacy/src/components/canvasFlow/customNode/tool/storyboard/StoryboardTable', () => ({
  default: ({
    editing,
    onChange,
    table,
    selectionMode,
    onToggleRow,
    onDragCellOutToCanvas,
  }: {
    editing: boolean
    onChange: (t: TableProtocol) => void
    table: TableProtocol
    selectionMode: boolean
    onToggleRow: (index: number) => void
    onDragCellOutToCanvas: (cell: { type: 'text'; value: string }, point: { x: number; y: number }) => void
  }) =>
    createElement('div', null, createElement('button', { 'data-editing': editing, onClick: () => onChange({ ...table, data: [{ a: { type: 'text', value: 'new' } }] }) }, '编辑单元格'),
      createElement('button', { onClick: () => onDragCellOutToCanvas({ type: 'text', value: 'first' }, { x: 12, y: 15 }) }, '拖出'),
      selectionMode && createElement('button', { onClick: () => onToggleRow(1) }, '选择第二行')),
}))
vi.mock('../legacy/src/components/canvasFlow/customNode/tool/storyboard/StoryboardNodeOperation', () => ({
  default: ({
    collaborative,
    editing,
    tableOpsDisabled,
    onRowsCountChange,
    onToggleExpand,
    onAspectRatioChange,
    onEnterGenerateMode,
    generateMode,
    generateAction,
    onDownloadExcel,
    showCompose,
    onComposeGrid,
  }: {
    collaborative: boolean
    editing: boolean
    tableOpsDisabled: boolean
    onRowsCountChange: (n: number) => void
    onToggleExpand: () => void
    onAspectRatioChange: (ratio: '16:9') => void
    onEnterGenerateMode?: () => void
    generateMode: boolean
    generateAction: ReactNode
    onDownloadExcel(): void
    showCompose: boolean
    onComposeGrid(): void
  }) => createElement('div', { 'data-collaborative': collaborative, 'data-editing': editing },
    createElement('button', { disabled: tableOpsDisabled, onClick: () => onRowsCountChange(1) }, '缩小'),
    createElement('button', { disabled: tableOpsDisabled, onClick: () => onAspectRatioChange('16:9') }, '比例'),
    createElement('button', { onClick: onToggleExpand }, '展开'),
    createElement('button', { onClick: onDownloadExcel }, '下载'),
    showCompose && createElement('button', { disabled: tableOpsDisabled, onClick: onComposeGrid }, '合成宫格'),
    onEnterGenerateMode && createElement('button', { onClick: onEnterGenerateMode }, '生成分镜'),
    generateMode && generateAction),
}))
import { CollaborativeStoryboardTool } from '../legacy/src/components/canvasFlow/customNode/tool/storyboard/CollaborativeStoryboardTool'
import { exportTableToExcel } from '../legacy/src/components/canvasFlow/customNode/tool/storyboard/excelExport'

const original = (): TableProtocol => ({ columns: [{ field: 'a', title: '画面', width: 200 }], rowsHeight: [200, 200], data: [
  { a: { type: 'text', value: 'first' } }, { a: { type: 'text', value: 'second' } },
] })
const node = (): Node => ({ id: 'board', type: 'storyboardTool', selected: true, position: { x: 0, y: 0 }, data: { table: original(), params: { aspectRatio: 'custom' } } })
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let change: ReturnType<typeof vi.fn>
const button = (name: string) => [...container.querySelectorAll('button')].find(item => item.textContent === name)!
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container); change = vi.fn()
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })

it('enables the native table after a double click and emits only a whole-table change', async () => {
  await act(async () => root.render(createElement(CollaborativeStoryboardTool, { node: node(), editable: true, change })))
  const cell = button('编辑单元格')
  expect(cell.dataset.editing).toBe('false')
  await act(async () => cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(cell.dataset.editing).toBe('true')
  await act(async () => cell.click())
  expect(change).toHaveBeenCalledWith({ table: expect.objectContaining({ data: [{ a: { type: 'text', value: 'new' } }] }) })
  expect(container.querySelector('[data-collaborative]')?.getAttribute('data-collaborative')).toBe('true')
})

it('requires confirmation before shrinking away content and applies ratio together with dimensions', async () => {
  await act(async () => root.render(createElement(CollaborativeStoryboardTool, { node: node(), editable: true, change })))
  await act(async () => button('缩小').click())
  expect(container.querySelector('[role=dialog]')).not.toBeNull()
  expect(change).not.toHaveBeenCalled()
  await act(async () => button('确定').click())
  expect(change.mock.calls[0][0].table.data).toHaveLength(1)
  await act(async () => button('比例').click())
  expect(change.mock.calls[1][0]).toMatchObject({ aspectRatio: '16:9', table: { columns: [{ width: 356 }], rowsHeight: [200, 200] } })
})

it('blocks editing for a lost lease and for forward-compatible cell fields', async () => {
  const extra = node()
  const table = original()
  Object.assign(table.data[0].a, { future: 'preserve' })
  extra.data.table = table
  await act(async () => root.render(createElement(CollaborativeStoryboardTool, { node: extra, editable: true, change })))
  await act(async () => button('编辑单元格').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(button('编辑单元格').dataset.editing).toBe('false')
  expect(container.textContent).toContain('无法编辑的字段')
  await act(async () => button('编辑单元格').click())
  expect(change).not.toHaveBeenCalled()
  await act(async () => root.render(createElement(CollaborativeStoryboardTool, { node: node(), editable: false, change })))
  expect(button('缩小').disabled).toBe(true)
  await act(async () => button('编辑单元格').click())
  expect(change).not.toHaveBeenCalled()
})

it('uses the native selection mode and submits only the selected rows for an estimate', async () => {
  const current = node()
  current.data.params = { storyboardParams: { model: 'test-model', resolution: '1K' } }
  const storyboard = vi.fn(async () => ({}))
  const view = { getState: () => ({ canExecute: true }), editors: { storyboard } } as CollaborationView
  await act(async () => root.render(createElement(CollaborativeStoryboardTool, { node: current, editable: true, change, view })))
  await act(async () => button('生成分镜').click())
  expect(button('试算').disabled).toBe(true)
  await act(async () => button('选择第二行').click())
  expect(button('试算').disabled).toBe(false)
  await act(async () => button('试算').click())
  expect(storyboard).toHaveBeenCalledWith('board', { rows: [1], params: { model: 'test-model', resolution: '1K' } })
})

it('exports the displayed table and creates dragged content with the captured revision', async () => {
  const apply = vi.fn(async () => ['created'])
  const edit = { version: '12', isCurrent: () => true, recordActivity: vi.fn(), save: vi.fn() }
  const graph = { edit: () => edit, apply } as CollaborationView['graph']
  const view = { graph } as CollaborationView
  await act(async () => root.render(createElement(CollaborativeStoryboardTool, { node: node(), editable: true, change, view })))
  await act(async () => button('下载').click())
  expect(exportTableToExcel).toHaveBeenCalledWith(original())
  await act(async () => button('编辑单元格').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  await act(async () => button('拖出').click())
  expect(apply).toHaveBeenCalledWith({ type: 'create', nodeType: 'text', position: { x: 12, y: 15 }, content: { type: 'text', value: 'first' } }, '12')
})

it('uses the recoverable tool export session for a storyboard grid', async () => {
  const current = node()
  const table = original()
  table.data[0].a = { type: 'image', value: 'https://assets.test/a.png' }
  table.data[1].a = { type: 'empty', value: '' }
  current.data.table = table
  const save = vi.fn(async () => 'https://assets.test/grid.png')
  const session = { pending: false, isCurrent: () => true, recordActivity: vi.fn(), save }
  const storyboardExport = vi.fn(async () => session)
  const view = {
    graph: { flushParameters: vi.fn(async () => {}) },
    editors: { storyboardExport },
    getState: () => ({ canExecute: true }),
  } as CollaborationView
  binding.get.mockReturnValue({ collaboration: view, store: { getState: () => ({ nodes: [current] }) } })
  await act(async () => root.render(createElement(CollaborativeStoryboardTool, { node: current, editable: true, change, view })))
  await act(async () => button('合成宫格').click())
  expect(storyboardExport).toHaveBeenCalledWith('board')
  expect(save).toHaveBeenCalledWith(expect.any(File))
  expect(container.textContent).toContain('宫格合成完成')
})

it('hides storyboard actions while another collaborator holds the node', async () => {
  await act(async () => root.render(createElement(CollaborativeStoryboardTool,
    { node: node(), editable: false, heldByOther: true, change })))
  expect(container.querySelector('[data-collaborative]')).toBeNull()
  expect(button('编辑单元格')).toBeDefined()
  await act(async () => root.render(createElement(CollaborativeStoryboardTool,
    { node: node(), editable: true, heldByOther: false, change })))
  expect(container.querySelector('[data-collaborative]')).not.toBeNull()
})
