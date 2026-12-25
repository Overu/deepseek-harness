// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ binding: undefined as undefined | { collaboration: {
  getState(): { occupancy: ReadonlyMap<string, { userId: string; displayName?: string; owned: boolean }> }
  subscribe(listener: () => void): () => void
} }, readOnly: false }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => fixture.binding }))
vi.mock('../src/collaboration/AdvancedToolNode', () => ({ AdvancedToolNode: () => null }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (select: (state: { readOnly: boolean }) => boolean) => select(fixture) }))
vi.mock('@xyflow/react', () => ({ NodeToolbar: ({ children }: { children: ReactNode }) => createElement('div', { 'data-toolbar': true }, children), Position: { Top: 'top' } }))

import withReadOnlyNodeGuard from '../legacy/src/components/canvasFlow/components/nodeControl/withReadOnlyNodeGuard'

it('reflects a remote node lock and removes it on release without changing node interaction', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  let state = { occupancy: new Map<string, { userId: string; displayName?: string; owned: boolean }>() }
  const listeners = new Set<() => void>()
  const update = (occupancy: typeof state.occupancy) => { state = { occupancy }; listeners.forEach(listener => listener()) }
  fixture.binding = {
    collaboration: {
      getState: () => state,
      subscribe: (listener) => {
        listeners.add(listener); return () => listeners.delete(listener)
      } } }
  fixture.readOnly = true
  const select = vi.fn()
  const Node = withReadOnlyNodeGuard(({ id }: { id: string }) => createElement('button', { onClick: select }, id))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(Node, { id: 'node-1' })))
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(container.querySelector('[data-readonly-node-guard]')).not.toBeNull()
    const Media = withReadOnlyNodeGuard(({ selected }: { id: string; type: string; selected: boolean }) =>
      createElement('div', null, selected ? 'run panel' : 'preview'))
    await act(async () => root.render(createElement(Media, { id: 'media', type: 'video', selected: true })))
    expect(container.textContent).toBe('run panel')
    const NativeText = withReadOnlyNodeGuard(({ id }: { id: string }) => createElement('div', null, id), true)
    await act(async () => root.render(createElement(NativeText, { id: 'text' })))
    expect(container.querySelector('[data-readonly-node-guard]')).toBeNull()
    await act(async () => root.render(createElement(Node, { id: 'node-1' })))
    await act(async () => update(new Map([['other', { userId: '7', owned: false }], ['node-1', { userId: '8', displayName: '协作者', owned: false }]])))
    expect(container.querySelector('[role="status"]')?.textContent).toContain('协作者 编辑中')
    expect(container.querySelector('[aria-hidden="true"].border-2')).not.toBeNull()
    await act(async () => update(new Map([['node-1', { userId: '8', owned: true }]])))
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(container.querySelector('[aria-hidden="true"].border-2')).not.toBeNull()
    await act(async () => update(new Map()))
    expect(container.querySelector('[aria-hidden="true"].border-2')).toBeNull()
    await act(async () => container.querySelector('button')?.click())
    expect(select).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount()); container.remove(); fixture.binding = undefined; fixture.readOnly = false
  }
  expect(listeners.size).toBe(0)
})

it('keeps personal canvases free of collaboration controls', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  fixture.binding = undefined; fixture.readOnly = false
  const Node = withReadOnlyNodeGuard(({ id }: { id: string }) => createElement('div', null, id))
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(Node, { id: 'node-1' })))
    expect(container.textContent).toBe('node-1')
    expect(container.querySelector('[data-readonly-node-guard]')).toBeNull()
    expect(container.querySelector('[role="status"]')).toBeNull()
  } finally { await act(async () => root.unmount()); container.remove() }
})
