// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { CollaborationView, CollaborationViewState } from '../src/collaboration/view'

const fixture = vi.hoisted(() => ({ modalPositions: [] as Array<{ anchor: number; head: number; scrollTop: number } | undefined>,
  binding: vi.fn(), parse: vi.fn() }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: fixture.binding }))
vi.mock('../src/collaboration/documentImport', () => ({ DOCUMENT_UPLOAD_POLICY: { allowedExtensions: ['.txt'] }, parseCanvasDocument: fixture.parse }))

vi.mock('@xyflow/react', () => ({
  Position: { Top: 'top' },
  NodeToolbar: ({ isVisible, children }: { isVisible: boolean; children: ReactNode }) => isVisible ? children : null,
}))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? children : null,
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', { role: 'dialog' }, children),
  DialogHeader: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
}))
vi.mock('../legacy/src/components/canvasFlow/components/richText/RichTextEditor', () => ({
  default: ({
    value,
    editable,
    onDoubleClick,
    onChange,
    initialPosition,
    positionRef,
  }: {
    value: string
    editable: boolean
    onDoubleClick: () => void
    onChange: (value: string) => void
    initialPosition?: { anchor: number; head: number; scrollTop: number }
    positionRef?: { current: { anchor: number; head: number; scrollTop: number } | null }
  }) => {
    if (positionRef) { fixture.modalPositions.push(initialPosition); positionRef.current = { anchor: 2, head: 3, scrollTop: 4 } }
    return createElement('textarea', { value, readOnly: !editable, onDoubleClick, onChange: event => onChange(event.currentTarget.value), 'aria-label': 'native text' })
  },
}))
vi.mock('../legacy/src/components/canvasFlow/customNode/text/TextNodeToolbar', () => ({
  default: ({ onOpenModal, onCloseModal }: { onOpenModal?: () => void; onCloseModal?: () => void }) =>
    createElement('div', null, onOpenModal && createElement('button', { onClick: onOpenModal }, '放大编辑'), onCloseModal && createElement('button', { onClick: onCloseModal }, '关闭编辑')),
}))
import { NativeTextBody } from '../legacy/src/components/canvasFlow/customNode/text/NativeTextBody'

it('edits a locked node in place and keeps the confirmed value separate from the draft', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  let state: CollaborationViewState = { status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
    people: { status: 'UNAVAILABLE', userCount: null, items: [], nextCursor: null }, occupancy: new Map(),
    selectedId: undefined, canEdit: true, canDraft: false, hasDraft: false, conflict: false, saving: false, locked: false }
  const listeners = new Set<() => void>()
  const update = (patch: Partial<CollaborationViewState>) => { state = { ...state, ...patch }; listeners.forEach(listener => listener()) }
  const change = vi.fn((_id: string, draft: string) => update({ draft }))
  const view: CollaborationView = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener); return () => listeners.delete(listener)
    },
    select: vi.fn(), change, save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn() }
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  const text = () => container.querySelector<HTMLTextAreaElement>('textarea')!
  try {
    await act(async () => root.render(createElement(NativeTextBody, { id: 'n', value: 'confirmed', title: '正文', collaboration: view })))
    expect(text().readOnly).toBe(true)
    await act(async () => text().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(text().readOnly).toBe(true)
    await act(async () => update({ selectedId: 'n', locked: true, canDraft: true }))
    expect(text().readOnly).toBe(false)
    expect(container.querySelector('[data-collaboration-draft]')).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text(), 'draft')
      text().dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(change).toHaveBeenCalledWith('n', 'draft')
    expect(text().value).toBe('draft')
    await act(async () => update({ saving: true }))
    expect(text().readOnly).toBe(false)
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click())
    expect(container.querySelector('[role="dialog"] textarea')?.getAttribute('readonly')).toBeNull()
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '关闭编辑')!.click())
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '放大编辑')!.click())
    expect(fixture.modalPositions.at(-1)).toEqual({ anchor: 2, head: 3, scrollTop: 4 })
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '关闭编辑')!.click())
    await act(async () => update({ draft: 'other content' }))
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '放大编辑')!.click())
    expect(fixture.modalPositions.at(-1)).toBeUndefined()
    await act(async () => update({ draft: 'draft', locked: false, canDraft: false }))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(text().value).toBe('draft')
    expect(text().readOnly).toBe(true)
    expect(change).toHaveBeenCalledTimes(1)
  } finally { await act(async () => root.unmount()); container.remove() }
})

it('keeps document import disabled when the shared graph is unavailable', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const state = { status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
    people: { status: 'UNAVAILABLE', userCount: null, items: [], nextCursor: null }, occupancy: new Map(),
    selectedId: 'n', canEdit: true, canDraft: true, hasDraft: false, conflict: false, saving: false, locked: true } as CollaborationViewState
  const view: CollaborationView = { getState: () => state, subscribe: () => () => {}, select: vi.fn(), change: vi.fn(),
    save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn() }
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(NativeTextBody, { id: 'n', value: '', title: '', collaboration: view })))
    expect(container.querySelector('input[type="file"]')).not.toBeNull()
    expect([...container.querySelectorAll('button')].find(button => button.ariaLabel === '本地上传文档')?.disabled).toBe(true)
    const empty = [...container.querySelectorAll('button')].find(button => button.textContent === '点击此处输入文本')!
    await act(async () => empty.click())
    expect(container.querySelector('textarea')?.readOnly).toBe(false)
    await act(async () => root.render(createElement(NativeTextBody, { id: 'n', value: 'protected', title: '', collaboration: view, editProtected: true, toolbarVisible: true })))
    expect(container.querySelector('textarea')?.readOnly).toBe(true)
    expect(container.querySelector('button, input[type=file]')).toBeNull()
  } finally { await act(async () => root.unmount()); container.remove() }
})

it('imports a document only into the original empty locked text node', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const state = { status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
    people: { status: 'UNAVAILABLE', userCount: null, items: [], nextCursor: null }, occupancy: new Map(),
    selectedId: 'n', canEdit: true, canDraft: true, hasDraft: false, conflict: false, saving: false, locked: true } as CollaborationViewState
  const edit = { version: '3', isCurrent: () => true, recordActivity: vi.fn(), save: vi.fn() }
  const graph = { edit: () => edit } as CollaborationView['graph']
  const view: CollaborationView = { graph, getState: () => state, subscribe: () => () => {}, select: vi.fn(), change: vi.fn(),
    save: vi.fn(async () => {}), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn() }
  fixture.binding.mockReturnValue({ canvasId: '42', collaboration: view })
  fixture.parse.mockResolvedValue('# 导入')
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(NativeTextBody, { id: 'n', value: '', title: '', collaboration: view })))
    await act(async () => [...container.querySelectorAll('button')].find(button => button.ariaLabel === '本地上传文档')!.click())
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', { value: [new File(['a'], 'a.txt')] })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    expect(view.change).toHaveBeenCalledWith('n', '# 导入')
    expect(view.save).toHaveBeenCalledWith('n', '# 导入')
    expect(fixture.parse).toHaveBeenCalledWith(expect.any(File), '42', '1', expect.any(Function), expect.any(AbortSignal))
  } finally { await act(async () => root.unmount()); container.remove() }
})
