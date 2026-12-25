// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
  local: vi.fn(), upload: vi.fn(), save: vi.fn(), flush: vi.fn(), error: vi.fn(),
  node: { id: 'n', type: 'image', data: {} }, state: { selectedId: 'n', locked: true, connected: true, canEdit: true },
}))
vi.mock('@/hooks/useFileUpload', () => ({ default: f.upload }))
vi.mock('@/components/common/fileControl/UploadPreview', () => ({ default: () => null }))
vi.mock('@/utils/file', () => ({ default: { convertToHtmlAccept: () => '' } }))
vi.mock('sonner', () => ({ toast: { error: f.error } }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (selector: (s: object) => unknown) => selector({ nodes: [f.node] }) }))
vi.mock('../src/canvas-service-binding', () => {
  const graph = { flushParameters: f.flush, edit: () => ({ save: f.save }) }
  const collaboration = { getState: () => f.state, graph, subscribe: () => () => {} }
  return { getCanvasViewBinding: () => ({ collaboration }) }
})
vi.mock('../src/collaboration/CollaborationUpload', () => ({
  CollaborationUpload: ({ children }: { children: ReactNode }) => createElement('button', { 'data-local': true }, children),
}))
vi.mock('../src/collaboration/LibraryPicker', () => ({
  CollaborationLibraryPicker: ({ children }: { children: ReactNode }) => createElement('button', { 'data-library': true }, children),
}))
import UploadContent from '../legacy/src/components/canvasFlow/components/nodeControl/UploadContent'
import { useMediaResults } from '../legacy/src/components/canvasFlow/components/nodeControl/useMediaResults'

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  f.state.locked = true
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it.each(['image', 'video', 'audio'])('mounts only the shared pickers in an empty %s body', async (type) => {
  f.node.type = type
  await act(async () => root.render(createElement(UploadContent, { nodeId: 'n', type, selected: true, onClick: f.local })))
  expect(host.querySelector('[data-local]')?.textContent).toContain('本地上传')
  expect(host.querySelector('[data-library]')?.textContent).toContain('从资产库上传')
  expect(f.upload).not.toHaveBeenCalled()
})

it('keeps native text entry separate from media selection', async () => {
  await act(async () => root.render(createElement(UploadContent, { type: 'text', selected: true, onClick: f.local })))
  await act(async () => host.querySelector<HTMLElement>('.peer')!.click())
  expect(f.local).toHaveBeenCalledOnce()
  expect(f.upload).not.toHaveBeenCalled()
})

it('orders the preview by the confirmed value and never applies an optimistic result after lock loss', async () => {
  const product = [{ value: 'a' }, { value: 'b' }]
  function Results() {
    const { previewUrls, canSet, handleSet } = useMediaResults('n', 'b', product, undefined, f.local)
    return createElement('button', { disabled: !canSet, onClick: () => void handleSet('a') }, previewUrls.join(','))
  }
  f.save.mockRejectedValue({ message: '锁已失效' })
  await act(async () => root.render(createElement(Results)))
  await act(async () => host.querySelector('button')!.click())
  expect(f.flush).toHaveBeenCalledWith('n')
  expect(f.save).toHaveBeenCalledWith({ type: 'selectResult', id: 'n', url: 'a' })
  expect(f.error).toHaveBeenCalledWith('锁已失效')
  expect(host.textContent).toBe('b,a')
  expect(product[0].value).toBe('a')
  expect(f.local).not.toHaveBeenCalled()
  f.state.locked = false
  await act(async () => root.render(createElement(Results)))
  expect(host.querySelector('button')!.disabled).toBe(true)
})
