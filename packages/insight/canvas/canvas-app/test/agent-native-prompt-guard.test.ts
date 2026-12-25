// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CollaborationViewState } from '../src/collaboration/view'

const fixtures = vi.hoisted(() => ({
  view: undefined as { subscribe: (listener: () => void) => () => void; getState: () => CollaborationViewState } | undefined,
}))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (select: (state: { readOnly: boolean }) => unknown) => select({ readOnly: true }) }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => ({ collaboration: fixtures.view }) }))
import ReadOnlyPromptGuard from '../legacy/src/components/canvasFlow/components/promptControl/ReadOnlyPromptGuard'

let state: CollaborationViewState
let notify: () => void
let root: ReturnType<typeof createRoot>
let container: HTMLDivElement
let onPaste: ReturnType<typeof vi.fn>

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  state = { selectedId: 'n', connected: true, locked: false, canEdit: false, conflict: false } as CollaborationViewState
  fixtures.view = { subscribe: (listener: () => void) => { notify = listener; return () => {} }, getState: () => state }
  onPaste = vi.fn()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(ReadOnlyPromptGuard, { nodeId: 'n', children: createElement('textarea', { onPaste }) })))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })

it('allows input only while the selected node lease remains valid, including an in-flight save', async () => {
  const textarea = container.querySelector('textarea')!
  expect(textarea.readOnly).toBe(true)
  textarea.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }))
  expect(onPaste).not.toHaveBeenCalled()
  state = { ...state, locked: true, canEdit: true }
  await act(async () => notify())
  expect(container.querySelector('textarea')).toBe(textarea)
  expect(textarea.readOnly).toBe(false)
  state = { ...state, canEdit: false, nativePending: 'n' }
  await act(async () => notify())
  expect(textarea.readOnly).toBe(false)
  state = { ...state, selectedId: 'other', canEdit: true }
  await act(async () => notify())
  expect(textarea.readOnly).toBe(true)
  state = { ...state, selectedId: 'n', connected: false }
  await act(async () => notify())
  expect(textarea.readOnly).toBe(true)
})
