// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
  save: vi.fn(), exportImage: vi.fn(), upload: vi.fn(), project: vi.fn(), error: vi.fn(), success: vi.fn(),
  mark: vi.fn(), close: vi.fn(), current: vi.fn(), activity: vi.fn(),
}))
vi.mock('@/components/ui/button', () => ({ Button: ({ children, ...props }: { children: ReactNode }) => createElement('button', props, children) }))
vi.mock('@/components/ui/button-group', () => ({ ButtonGroup: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/ui/ins-tooltip', () => ({ default: ({ label, children }: { label: string; children: ReactNode }) => createElement('div', { 'data-label': label }, children) }))
vi.mock('lucide-react', () => ({ Download: () => null, Save: () => null, X: () => null, Loader2: () => null }))
vi.mock('sonner', () => ({ toast: { error: f.error, success: f.success } }))
vi.mock('@/api/editor', () => ({ uploadEditorInfo: f.project }))
vi.mock('@/services/upload/uploadFile', () => ({ uploadFile: f.upload }))
vi.mock('../legacy/src/routes/editor/components/Header/DownloadDialog', () => ({ DownloadDialog: () => null }))
vi.mock('../legacy/src/routes/editor/components/Header/ExitConfirmDialog', () => ({ ExitConfirmDialog: () => null }))
vi.mock('../legacy/src/routes/editor/core/utils/canvasSerializer', () => ({ analyzeCanvasData: () => ({ optimizedData: {} }) }))
vi.mock('../legacy/src/routes/editor/hooks/useEditorEngine', () => ({ useEditorEngine: () => ({ getCanvas: () => ({}), exportImage: f.exportImage }) }))
vi.mock('../legacy/src/routes/editor/store/editorStore', () => {
  const state = { params: { canvasId: '1', nodeId: 'n', onClose: f.close, collaboration: {
    isCurrent: f.current, recordActivity: f.activity, save: f.save, subscribe: () => () => {},
  } }, isDirty: true, documentVersion: 2, markDocumentSaved: f.mark, resetDocumentState: vi.fn() }
  const useEditorStore = Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
    getState: () => state,
    setState: () => {},
  })
  return { useEditorStore }
})
import { Header } from '../legacy/src/routes/editor/components/Header/Header'

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  f.current.mockReturnValue(true)
  f.save.mockResolvedValue('https://example.test/result.png')
  f.exportImage.mockReturnValue('data:image/png;base64,YWJj')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it('exports the edited image through the original collaborative session without personal uploads', async () => {
  await act(async () => root.render(createElement(Header)))
  await act(async () => host.querySelector<HTMLButtonElement>('[data-label="保存"] button')!.click())
  expect(f.activity).toHaveBeenCalledOnce()
  expect(f.save).toHaveBeenCalledWith(expect.any(File))
  expect(f.save.mock.calls[0][0].type).toBe('image/png')
  expect(f.mark).toHaveBeenCalledWith(2)
  expect(f.upload).not.toHaveBeenCalled()
  expect(f.project).not.toHaveBeenCalled()
})

it('preserves the unsaved document when the original editing session expires', async () => {
  f.current.mockReturnValue(false)
  await act(async () => root.render(createElement(Header)))
  await act(async () => host.querySelector<HTMLButtonElement>('[data-label="保存"] button')!.click())
  expect(f.save).not.toHaveBeenCalled()
  expect(f.mark).not.toHaveBeenCalled()
  expect(f.error).toHaveBeenCalledWith('画布或输入素材已变化，请重新打开编辑器')
})

it('reports an unconfirmed export from another window without marking the project saved', async () => {
  f.save.mockRejectedValue({ code: 'COMMAND_RESULT_UNKNOWN', message: '导出未完成或结果未确认，请先核对素材库和画布' })
  await act(async () => root.render(createElement(Header)))
  await act(async () => host.querySelector<HTMLButtonElement>('[data-label="保存"] button')!.click())
  expect(f.error).toHaveBeenCalledWith('导出未完成或结果未确认，请先核对素材库和画布')
  expect(f.mark).not.toHaveBeenCalled()
})
