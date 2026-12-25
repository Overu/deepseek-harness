// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
  quote: vi.fn(),
  submit: vi.fn(),
  upload: vi.fn(),
  change: vi.fn(),
  toolbar: undefined as Record<string, unknown> | undefined,
}))
vi.mock('@/api/tool', () => ({ calculateExternalTaskCost: f.quote, createExternalTask: f.submit }))
vi.mock('@/store/flowStore', () => ({ syncCanvasVersionNumber: vi.fn() }))
vi.mock('@/services/upload/uploadFile', () => ({ uploadFile: f.upload }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/components/ui/dialog', () => {
  const Wrap = ({ children }: { children: ReactNode }) => children
  return { Dialog: Wrap, DialogTitle: Wrap, DialogContent: Wrap }
})
vi.mock('../legacy/src/routes/editor/components/Inpaint/InpaintCanvas', () => ({ InpaintCanvas: () => null }))
vi.mock('../legacy/src/routes/editor/components/Inpaint/InpaintToolbar', () => ({ InpaintToolbar: (props: Record<string, unknown>) => { f.toolbar = props; return null } }))
vi.mock('../legacy/src/routes/editor/hooks/useInpaintEngine', () => ({ useInpaintEngine: () => ({ canvasRef: vi.fn(), containerRef: vi.fn(), isReady: false, imageInfo: null, recenter: vi.fn(), zoomBy: vi.fn(), panBy: vi.fn() }) }))
import ImageInpaintExtension from '../legacy/src/routes/editor/inpaint'

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const props = { canvasId: '7', nodeId: 'n', imageList: ['https://example.test/input.png'],
  onPrepareChildNode: vi.fn(), onSubmitFailure: vi.fn(), collaboration: { editable: true, prompt: '文字', resolution: '2K' as const, onChange: f.change } }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it('edits shared prompt and resolution without calling personal task or upload APIs', async () => {
  await act(async () => root.render(createElement(ImageInpaintExtension, props)))
  expect(f.toolbar).toMatchObject({ collaborative: true, editingDisabled: false, prompt: '文字', resolution: '2K' })
  await act(async () => {
    ;(f.toolbar!.onPromptChange as (value: string) => void)('新的描述')
    ;(f.toolbar!.onResolutionChange as (value: string) => void)('4K')
    await (f.toolbar!.onSend as () => Promise<void>)()
  })
  expect(f.change).toHaveBeenCalledWith({ prompt: '新的描述' })
  expect(f.change).toHaveBeenCalledWith({ resolution: '4K' })
  expect(f.quote).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.upload).not.toHaveBeenCalled()
  await act(async () =>
    root.render(
      createElement(ImageInpaintExtension, { ...props, collaboration: { ...props.collaboration, editable: false } }),
    ),
  )
  expect(f.toolbar).toMatchObject({ collaborative: true, editingDisabled: true })
})
