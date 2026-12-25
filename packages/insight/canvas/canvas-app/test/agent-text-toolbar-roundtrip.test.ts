// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { CollaborationView, CollaborationViewState } from '../src/collaboration/view'
import { unavailablePeople } from '../src/collaboration/people'
import { NativeTextBody } from '../legacy/src/components/canvasFlow/customNode/text/NativeTextBody'

vi.mock('@xyflow/react', () => ({
  NodeToolbar: ({ children, isVisible }: { children: ReactNode; isVisible: boolean }) => isVisible ? children : null,
  Position: { Top: 'top' },
}))

it('round-trips a plain paragraph through heading formatting and closes the expanded editor without an extra write', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // jsdom has no layout engine for ProseMirror's scroll-to-selection checks.
  Object.assign(Range.prototype, { getClientRects: () => [], getBoundingClientRect: () => new DOMRect() })
  const original = '在这里输入文本内容'
  let state: CollaborationViewState = {
    status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
    people: unavailablePeople(), occupancy: new Map(), canEdit: true, canDraft: true,
    selectedId: 'n', locked: true, hasDraft: false, conflict: false, saving: false, draft: original,
  }
  const listeners = new Set<() => void>()
  const change = vi.fn((_id: string, draft: string) => {
    state = { ...state, draft, hasDraft: true }
    listeners.forEach(listener => listener())
  })
  const collaboration: CollaborationView = {
    getState: () => state, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    change, select: vi.fn(), release: vi.fn(), save: vi.fn(), retry: vi.fn(), discard: vi.fn(), quota: vi.fn(),
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const click = async (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
  try {
    await act(async () => root.render(createElement(NativeTextBody, { id: 'n', title: '正文', value: original, collaboration })))
    expect(container.querySelector('[contenteditable="false"]')?.textContent).toBe(original)
    await click('button[aria-label="放大编辑"]')
    expect(document.querySelector('[role="dialog"] [contenteditable="true"]')?.textContent).toBe(original)
    expect(change).not.toHaveBeenCalled()
    const heading = '[role="dialog"] button[aria-label="一级标题"]'
    await click(heading)
    expect(change).toHaveBeenLastCalledWith('n', '# ' + original)
    await click(heading)
    expect(change).toHaveBeenLastCalledWith('n', original)
    await click('[role="dialog"] button[aria-label="关闭"]')
    expect(change).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[contenteditable="false"] p')?.textContent).toBe(original)
  } finally {
    await act(async () => root.unmount())
    container.remove()
    Reflect.deleteProperty(Range.prototype, 'getClientRects')
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    vi.unstubAllGlobals()
  }
})
