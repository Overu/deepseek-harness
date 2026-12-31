// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  version: '1', editable: true, history: vi.fn().mockResolvedValue(undefined),
  nodes: [] as Array<{
    id: string
    parentId?: string
    deletable?: boolean
    type?: string
    selected: boolean
    position: { x: number; y: number }
    width: number
    height: number
    data: Record<string, unknown>
  }>,
  edges: [] as Array<{ id: string; selected: boolean }>,
  zip: vi.fn(), download: vi.fn(), apply: vi.fn(), error: vi.fn(), success: vi.fn(), references: vi.fn(), selection: vi.fn(),
}))

vi.mock('@xyflow/react', () => ({
  useNodes: () => fixture.nodes,
  useEdges: () => fixture.edges,
  NodeToolbar: ({ children, position }: { children: ReactNode; position: string }) => createElement('div', { 'data-position': position }, children),
  Position: { Top: 'top' },
}))
vi.mock('sonner', () => ({ toast: { error: fixture.error, success: fixture.success } }))
vi.mock('../legacy/src/components/canvasFlow/utils/toolUtil', () => ({ default: { defaultWidth: 400, defaultHeight: 400,
  collectDownloadableMediaNodes: (nodes: typeof fixture.nodes) =>
    nodes.flatMap(node => node.data.value ? [{ url: node.data.value, filename: node.id }] : []),
} }))
vi.mock('@/utils', () => ({ downloadFile: fixture.download, downloadFilesAsZip: fixture.zip, isSvgImageUrl: () => false }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: { getState: () => ({
  nodes: fixture.nodes,
  actions: { setNodes: (nodes: typeof fixture.nodes) => { fixture.nodes = nodes } },
}) } }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => ({
  collaboration: {
    history: { available: () => true, apply: fixture.history },
    graph: { version: () => fixture.version, apply: fixture.apply },
    getState: () => fixture.editable ? enabled : disabled,
    subscribe: () => () => {},
  },
}) }))

const enabled = { canEdit: true, occupancy: new Map<string, { owned: boolean }>() }
const disabled = { canEdit: false }
import { CollaborationGraphActions } from '../legacy/src/components/canvasFlow/CollaborationGraphActions'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const key = async (event: KeyboardEvent, target: EventTarget = document.body) => { await act(async () => target.dispatchEvent(event)) }
const event = (key: string, options: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fixture.history.mockClear(); fixture.version = '1'; fixture.editable = true; enabled.occupancy.clear()
  fixture.nodes = [{ id: 'a', type: 'text', selected: true, position: { x: 20, y: 30 }, width: 400, height: 400, data: {} }]
  fixture.edges = []
  fixture.apply.mockReset().mockResolvedValue([])
  fixture.error.mockReset()
  fixture.success.mockReset()
  fixture.references.mockReset()
  fixture.selection.mockReset()
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  await act(async () =>
    root.render(
      createElement(CollaborationGraphActions, {
        onReferenceSelection: fixture.references,
        onGraphSelection: fixture.selection,
      }),
    ),
  )
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })

it('removes the temporary single-node toolbar and selects a keyboard duplicate for the host', async () => {
  fixture.apply.mockImplementation(async () => {
    fixture.nodes.push({ id: 'b', type: 'text', selected: false, position: { x: 60, y: 70 }, width: 100, height: 80, data: {} })
    return ['b']
  })
  expect(container.querySelector('[aria-label="复制副本"], [aria-label="删除所选"], [aria-label="节点参数"]')).toBeNull()
  await key(event('d', { metaKey: true }))
  expect(fixture.apply).toHaveBeenCalledWith({ type: 'duplicate', ids: ['a'], offset: { x: 40, y: 40 } }, '1')
  expect(fixture.nodes.filter(node => node.selected).map(node => node.id)).toEqual(['b'])
  expect(fixture.references).toHaveBeenCalledOnce()
  expect(fixture.selection).toHaveBeenCalledWith('b')
})

it.each(['text', 'image', 'video', 'audio', 'videoEditorTool', 'future'])('leaves single %s node actions to the native toolbar', async (type) => {
  fixture.nodes = [{ ...fixture.nodes[0], type }]
  await act(async () => root.render(createElement(CollaborationGraphActions)))
  expect(container.childElementCount).toBe(0)
})

it('rejects a clipboard copy after a remote version change', async () => {
  let text = ''
  const data = { files: [], setData: (_: string, value: string) => { text = value }, getData: () => text }
  const copy = Object.assign(new Event('copy', { bubbles: true, cancelable: true }), { clipboardData: data })
  await act(async () => document.body.dispatchEvent(copy))
  expect(copy.defaultPrevented).toBe(true)
  fixture.version = '2'
  const paste = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: data })
  await act(async () => document.body.dispatchEvent(paste))
  expect(paste.defaultPrevented).toBe(true)
  expect(fixture.apply).not.toHaveBeenCalled()
  expect(fixture.error).toHaveBeenCalledWith('画布已更新，请重新选择节点')
})

it('keeps keyboard input and shortcuts inside editable fields', async () => {
  const input = document.createElement('textarea'); container.append(input); input.focus()
  for (const command of [event('Delete'), event('c', { metaKey: true }), event('ArrowRight', { altKey: true })]) {
    await key(command, input)
    expect(command.defaultPrevented).toBe(false)
  }
  expect(fixture.apply).not.toHaveBeenCalled()
  input.remove()
})

it('sends keyboard movement, resize and deletion through graph actions', async () => {
  await key(event('ArrowRight', { altKey: true }))
  expect(fixture.apply).toHaveBeenLastCalledWith({ type: 'move', positions: [{ id: 'a', x: 30, y: 30 }] }, '1')
  await key(event('ArrowDown', { altKey: true, shiftKey: true }))
  expect(fixture.apply).toHaveBeenLastCalledWith({ type: 'resize', id: 'a', x: 20, y: 30, width: 400, height: 410 }, '1')
  await key(event('Delete'))
  expect(fixture.apply).toHaveBeenLastCalledWith({ type: 'delete', ids: ['a'], edgeIds: [] }, '1')
  expect(fixture.references).toHaveBeenCalledOnce()
  expect(fixture.selection).toHaveBeenCalledWith(null)
})

it('deletes only selected edges without adding a floating toolbar', async () => {
  fixture.nodes = fixture.nodes.map(node => ({ ...node, selected: false }))
  fixture.edges = [{ id: 'keep', selected: false }, { id: 'remove', selected: true }]
  await act(async () => root.render(createElement(CollaborationGraphActions, { onReferenceSelection: fixture.references })))
  expect(container.childElementCount).toBe(0)
  await key(event('Delete'))
  expect(fixture.apply).toHaveBeenCalledWith({ type: 'delete', ids: [], edgeIds: ['remove'] }, '1')
})

it('defers to native editors and modal dialogs while routing canvas history shortcuts', async () => {
  await key(event('z', { metaKey: true }))
  await key(event('Z', { ctrlKey: true, shiftKey: true }))
  await key(event('y', { ctrlKey: true }))
  const modal = document.createElement('div')
  modal.setAttribute('role', 'dialog')
  modal.dataset.state = 'open'
  container.append(modal)
  await key(event('Delete'))
  await key(event('z', { metaKey: true }))
  expect(fixture.history.mock.calls).toEqual([['undo'], ['redo'], ['redo']])
  expect(fixture.apply).not.toHaveBeenCalled()
})

it('pastes consecutive copies of the original with separate offsets and defers a new file clipboard', async () => {
  let value = ''
  const data = { files: [] as File[], setData: (_: string, text: string) => { value = text }, getData: () => value }
  const send = async (type: string) => {
    const command = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clipboardData: data })
    await act(async () => document.body.dispatchEvent(command))
    return command.defaultPrevented
  }
  fixture.apply.mockImplementation(async () => { fixture.version = String(Number(fixture.version) + 1); return [] })
  await send('copy')
  expect(await send('paste')).toBe(true)
  expect(await send('paste')).toBe(true)
  expect(fixture.apply).toHaveBeenLastCalledWith({ type: 'duplicate', ids: ['a'], offset: { x: 80, y: 80 } }, '2')
  data.files.push(new File(['x'], 'copy.png', { type: 'image/png' }))
  expect(await send('paste')).toBe(false)
  expect(fixture.apply).toHaveBeenCalledTimes(2)
})

it('routes grouping and its shortcut to the versioned collaboration graph', async () => {
  fixture.nodes = [...fixture.nodes, { id: 'b', type: 'text', selected: true, position: { x: 500, y: 30 }, width: 400, height: 400, data: {} }]
  fixture.apply.mockImplementation(async () => {
    fixture.nodes.push({ id: 'group-1', type: 'group', selected: false, position: { x: 20, y: 30 }, width: 900, height: 400, data: {} })
    return ['group-1']
  })
  await act(async () =>
    root.render(
      createElement(CollaborationGraphActions, {
        onReferenceSelection: fixture.references,
        onGraphSelection: fixture.selection,
      }),
    ),
  )
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="组合"]')!.click())
  expect(fixture.apply).toHaveBeenCalledWith({ type: 'group', ids: ['a', 'b'] }, '1')
  expect(fixture.nodes.filter(node => node.selected).map(node => node.id)).toEqual(['group-1'])
  expect(fixture.references).toHaveBeenCalledOnce()
  expect(fixture.selection).toHaveBeenCalledWith(null)
  fixture.nodes = fixture.nodes.map(node => ({ ...node, selected: node.id === 'a' || node.id === 'b' }))
  await act(async () => root.render(createElement(CollaborationGraphActions)))
  const shortcut = event('g', { metaKey: true })
  await key(shortcut)
  expect(shortcut.defaultPrevented).toBe(true)
  expect(fixture.apply).toHaveBeenLastCalledWith({ type: 'group', ids: ['a', 'b'] }, '1')
})

it('routes layout selection through one versioned graph command', async () => {
  fixture.nodes = [...fixture.nodes, { id: 'b', type: 'text', selected: true, position: { x: 500, y: 30 }, width: 400, height: 400, data: {} }]
  await act(async () => root.render(createElement(CollaborationGraphActions)))
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="排列"]')!.click())
  const vertical = [...document.querySelectorAll('button')].find(button => button.textContent === '纵向排列')!
  await act(async () => vertical.click())
  expect(fixture.apply).toHaveBeenCalledWith({ type: 'layout', ids: ['a', 'b'], mode: 'vertical' }, '1')
  expect(document.querySelector('[aria-label="排列"][role="dialog"]')).toBeNull()
})

it('layouts the children of a selected group', async () => {
  fixture.nodes = [
    { id: 'g', type: 'group', selected: true, position: { x: 0, y: 0 }, width: 400, height: 400, data: {} },
    { id: 'a', parentId: 'g', type: 'text', selected: false, position: { x: 10, y: 10 }, width: 100, height: 100, data: {} },
    { id: 'b', parentId: 'g', type: 'text', selected: false, position: { x: 150, y: 10 }, width: 100, height: 100, data: {} },
  ]
  await act(async () => root.render(createElement(CollaborationGraphActions)))
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="排列"]')!.click())
  await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === '宫格排列')!.click())
  expect(fixture.apply).toHaveBeenCalledWith({ type: 'layout', ids: ['a', 'b'], mode: 'grid' }, '1')
})

it('ungroups through the shared graph and omits the action for protected groups', async () => {
  fixture.nodes = [{ id: 'group-1', type: 'group', selected: true, position: { x: 0, y: 0 }, width: 400, height: 400, data: {} }]
  await act(async () =>
    root.render(
      createElement(CollaborationGraphActions, {
        onReferenceSelection: fixture.references,
        onGraphSelection: fixture.selection,
      }),
    ),
  )
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="解组"]')!.click())
  expect(fixture.apply).toHaveBeenCalledWith({ type: 'ungroup', id: 'group-1' }, '1')
  expect(fixture.references).toHaveBeenCalledOnce()
  expect(fixture.selection).toHaveBeenCalledWith(null)
  fixture.nodes = [{ ...fixture.nodes[0], data: { ungroupable: false } }]
  await act(async () => root.render(createElement(CollaborationGraphActions)))
  expect(container.querySelector('button[aria-label="解组"]')).toBeNull()
})

it('groups only the selected ancestors and independent nodes', async () => {
  fixture.nodes = [
    { id: 'g', type: 'group', selected: true, position: { x: 0, y: 0 }, width: 400, height: 400, data: {} },
    { id: 'child', parentId: 'g', type: 'text', selected: true, position: { x: 10, y: 10 }, width: 100, height: 100, data: {} },
    { id: 'other', type: 'text', selected: true, position: { x: 500, y: 0 }, width: 100, height: 100, data: {} },
  ]
  await act(async () => root.render(createElement(CollaborationGraphActions)))
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="组合"]')!.click())
  expect(fixture.apply).toHaveBeenCalledWith({ type: 'group', ids: ['g', 'other'] }, '1')
})

it('uses the baseline action order and hides deletion for groups with protected descendants', async () => {
  const node = fixture.nodes[0]
  fixture.nodes = [node, { ...node, id: 'b' }]
  await act(async () => root.render(createElement(CollaborationGraphActions)))
  const labels = () => [...container.querySelectorAll('[data-position=top] button')].map(button => button.ariaLabel)
  expect(labels()).toEqual(['组合', '排列', '复制', '删除'])
  fixture.nodes = [{ ...node, type: 'group' }, { ...node, parentId: 'a', id: 'b', selected: false, deletable: false }]
  await act(async () => root.render(createElement(CollaborationGraphActions)))
  expect(labels()).toEqual(['排列'])
  expect(fixture.apply).not.toHaveBeenCalled()
})

it('downloads only media in the selected group without writing the graph', async () => {
  const base = fixture.nodes[0]
  fixture.nodes = [
    { ...base, id: 'g', type: 'group' },
    ...['a', 'b', 'outside'].map(id => ({ ...base, id, type: 'image', parentId: id === 'outside' ? 'other' : 'g',
      selected: false, data: { value: 'https://example.test/' + id } })),
  ]
  await act(async () => root.render(createElement(CollaborationGraphActions)))
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="下载"]')!.click())
  expect(fixture.zip).toHaveBeenCalledExactlyOnceWith(['a', 'b'].map(filename => ({ filename, url: 'https://example.test/' + filename })))
  expect(fixture.apply).not.toHaveBeenCalled()
})

it('hides group actions when a selected group is held by another collaborator', async () => {
  fixture.nodes = [{ ...fixture.nodes[0], type: 'group' }]
  enabled.occupancy.set('a', { owned: false })
  await act(async () => root.render(createElement(CollaborationGraphActions)))
  expect(container.querySelector('[data-position]')).toBeNull()
  enabled.occupancy.clear()
  await act(async () => root.render(createElement(CollaborationGraphActions)))
  expect(container.querySelector('[data-position]')).not.toBeNull()
})
