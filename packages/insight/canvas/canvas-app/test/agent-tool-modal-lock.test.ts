// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { CollaborationViewState } from '../src/collaboration/view'

const fixture = vi.hoisted(() => ({
  view: undefined as { getState(): CollaborationViewState; subscribe(listener: () => void): () => void } | undefined,
}))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (select: (state: object) => unknown) => select({ readOnly: true, nodes: [], edges: [], canvasId: '1' }) }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => ({ collaboration: fixture.view }) }))
vi.mock('@/components/canvasFlow/utils/util', () => ({ default: { getSourceMap: () => ({ texts: [], images: [], videos: [] }) } }))
import ToolModal from '../legacy/src/components/canvasFlow/components/promptControl/ToolModal'

it('enables its original tool prompt only while that node has an active collaboration lease', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  let state = { selectedId: 'tool', connected: true, locked: true, canEdit: true, conflict: false } as CollaborationViewState
  let notify = () => {}
  fixture.view = { getState: () => state, subscribe: (listener) => { notify = listener; return () => {} } }
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(ToolModal, { id: 'tool' }, createElement('textarea'))))
    expect(host.querySelector('textarea')?.readOnly).toBe(false)
    state = { ...state, selectedId: 'another' }
    await act(async () => notify())
    expect(host.querySelector('textarea')?.readOnly).toBe(true)
    state = { ...state, selectedId: 'tool', locked: false }
    await act(async () => notify())
    expect(host.querySelector('textarea')?.readOnly).toBe(true)
  } finally { await act(async () => root.unmount()); fixture.view = undefined; vi.unstubAllGlobals() }
})
