// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  binding: undefined as undefined | {
    collaboration: {
      graph?: { version(): string; apply: ReturnType<typeof vi.fn> }
      getState(): object
      subscribe(listener: () => void): () => void
    }
  },
}))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => fixture.binding }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (select: (state: object) => unknown) => select({ readOnly: true, zoom: 1, nodes: [] }) }))
vi.mock('@xyflow/react', () => ({ Position: { Top: 'top' }, NodeToolbar: ({ children, isVisible }: { children: ReactNode; isVisible: boolean }) => isVisible ? children : null }))
vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children: ReactNode }) => children,
  SelectContent: ({ children }: { children: ReactNode }) => children,
  SelectItem: ({ children }: { children: ReactNode }) => children,
  SelectTrigger: ({ children }: { children: ReactNode }) => children,
  SelectValue: () => null,
}))
import NodeTitle from '../legacy/src/components/canvasFlow/components/nodeControl/NodeTitle'

it('preserves an in-progress title during a local save and clears it when the connection or lock is lost', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  let state = { selectedId: 'n', locked: true, connected: true, synchronized: true, canEdit: true, nativePending: undefined as string | undefined }
  const listeners = new Set<() => void>()
  const update = (patch: Partial<typeof state>) => { state = { ...state, ...patch }; listeners.forEach(listener => listener()) }
  fixture.binding = {
    collaboration: {
      getState: () => state,
      subscribe: (listener) => {
        listeners.add(listener); return () => listeners.delete(listener)
      } } }
  const edit = vi.fn(); const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(NodeTitle, { name: '原始标题', nodeId: 'n', nodeType: 'text', selected: true, onEdit: edit })))
    const input = container.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '草稿标题')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => update({ canEdit: false, synchronized: false, nativePending: 'n' }))
    expect(container.querySelector('input')?.value).toBe('草稿标题')
    await act(async () => update({ connected: false }))
    expect(container.querySelector('input')).toBeNull()
    expect(container.textContent).toContain('原始标题')
    await act(async () => update({ connected: true, locked: true, synchronized: true, canEdit: true, nativePending: undefined }))
    expect(container.querySelector('input')?.value).toBe('原始标题')
    expect(edit).not.toHaveBeenCalled()
    await act(async () => update({ locked: false }))
    expect(container.querySelector('input')).toBeNull()
  } finally { await act(async () => root.unmount()); container.remove(); fixture.binding = undefined }
})

it('submits inline group titles once at the original version and blocks foreign locks', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let version = '1'
  let state = { canEdit: true, occupancy: new Map<string, { owned: boolean }>() }
  const apply = vi.fn().mockResolvedValue([])
  const edit = vi.fn()
  const listeners = new Set<() => void>()
  fixture.binding = { collaboration: { graph: { version: () => version, apply }, getState: () => state,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) } } }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const render = () => root.render(createElement(NodeTitle, { name: '原始标题', nodeId: 'g', nodeType: 'group', selected: true, onEdit: edit }))
  try {
    await act(async () => render())
    const input = container.querySelector('input')!
    await act(async () => input.focus())
    version = '2'
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '新标题')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    await act(async () => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(apply).toHaveBeenCalledExactlyOnceWith({ type: 'renameGroup', id: 'g', title: '新标题' }, '1')
    expect(edit).not.toHaveBeenCalled()
    state = { ...state, occupancy: new Map([['g', { owned: false }]]) }
    await act(async () => listeners.forEach(listener => listener()))
    expect(container.querySelector('input')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    container.remove()
    fixture.binding = undefined
    vi.unstubAllGlobals()
  }
})
