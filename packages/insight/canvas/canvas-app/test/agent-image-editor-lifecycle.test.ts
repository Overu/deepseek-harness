// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ observed: [] as string[], read: () => '', dispose: vi.fn() }))
vi.mock('../legacy/src/routes/editor/components/Canvas/CanvasStage', () => ({ CanvasStage: () => { f.observed.push(f.read()); return createElement('div', null, f.read()) } }))
vi.mock('../legacy/src/routes/editor/core/EditorEngine', () => ({ EditorEngine: { getInstance: () => ({ dispose: f.dispose }) } }))
vi.mock('../legacy/src/routes/editor/components/common/UploadStatusToast', () => ({ UploadStatusToast: () => null }))
vi.mock('@/components/ui/dialog', () => {
  const Wrap = ({ children }: { children: ReactNode }) => children
  return { Dialog: Wrap, DialogTitle: Wrap, DialogContent: Wrap }
})
import { useEditorStore } from '../legacy/src/routes/editor/store/editorStore'
import EditorModal from '../legacy/src/routes/editor'
f.read = () => useEditorStore.getState().params.nodeId ?? 'missing'

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  f.observed = []
  useEditorStore.getState().setParams({ canvasId: 'stale', nodeId: 'old' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it('mounts each editor only after its own node parameters are installed', async () => {
  await act(async () => root.render(createElement(EditorModal, { canvasId: '1', nodeId: 'first' })))
  expect(f.observed).toEqual(['first'])
  await act(async () => root.render(null))
  expect(useEditorStore.getState().params).toEqual({})
  await act(async () => root.render(createElement(EditorModal, { canvasId: '2', nodeId: 'second' })))
  expect(f.observed).toEqual(['first', 'second'])
  expect(useEditorStore.getState().params).toMatchObject({ canvasId: '2', nodeId: 'second' })
})

it('does not replace or clear the first editor when a second editor opens', async () => {
  const secondHost = document.createElement('div')
  document.body.append(secondHost)
  const second = createRoot(secondHost)
  try {
    await act(async () => root.render(createElement(EditorModal, { canvasId: '1', nodeId: 'first' })))
    await act(async () => second.render(createElement(EditorModal, { canvasId: '2', nodeId: 'second' })))
    expect(secondHost.textContent).toContain('已有图片编辑器打开')
    expect(useEditorStore.getState().params.nodeId).toBe('first')
    await act(async () => second.unmount())
    expect(useEditorStore.getState().params.nodeId).toBe('first')
  } finally { secondHost.remove() }
})
