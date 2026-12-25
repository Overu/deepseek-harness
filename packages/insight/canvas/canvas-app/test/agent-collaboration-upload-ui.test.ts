// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Node } from '@xyflow/react'
import type { CollaborationView, CollaborationViewState } from '../src/collaboration/view'

const mocked = vi.hoisted(() => ({ binding: vi.fn(), material: vi.fn(), upload: vi.fn(), validate: vi.fn(), error: vi.fn() }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: mocked.binding }))
vi.mock('../src/collaboration/uploads', () => ({
  canvasUploadAccept: { image: 'image/*', video: 'video/*', audio: 'audio/*' },
  canvasUploadCopy: { image: '上传图片', video: '上传视频', audio: '上传音频', uploading: '正在上传素材…', replace: { image: '替换图片' }, paused: '画布状态已变化' },
  uploadCanvasMaterial: mocked.upload, validateCanvasMedia: mocked.validate,
}))
vi.mock('sonner', () => ({ toast: { error: mocked.error } }))
import { CollaborationUpload } from '../src/collaboration/CollaborationUpload'

const state = { canEdit: true, selectedId: 'node-1', locked: true, actorUserId: '42' } as CollaborationViewState
const current = vi.fn()
const view = {
  graph: { edit: () => ({ recordActivity() {}, isCurrent: current }) },
  subscribe: () => () => {},
  getState: () => state,
  material: mocked.material,
} as CollaborationView
const node = { id: 'node-1', type: 'image', position: { x: 0, y: 0 }, data: { value: '' } } satisfies Node
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  current.mockReturnValue(true)
  mocked.binding.mockReturnValue({ canvasId: '7', collaboration: view })
  mocked.validate.mockResolvedValue(undefined)
  mocked.upload.mockResolvedValue('https://example.com/image.png')
  mocked.material.mockImplementation(async (_node: string, resolve: (active: () => boolean) => Promise<string>) => resolve(() => true))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('selects an image and submits it through the shared editing session', async () => {
  await act(async () => root.render(createElement(CollaborationUpload, { node, view })))
  const file = new File(['test'], 'test.png', { type: 'image/png' })
  await act(async () => container.querySelector('button')!.click())
  const input = container.querySelector('input')!
  expect(input.accept).toBe('image/*')
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
  expect(mocked.validate).toHaveBeenCalledWith('image', file)
  expect(mocked.material).toHaveBeenCalledWith('node-1', expect.any(Function))
  expect(mocked.upload).toHaveBeenCalledWith('7', '42', 'node-1', 'image', file, expect.any(Function), expect.any(AbortSignal))
  expect(mocked.error).not.toHaveBeenCalled()
})

it('offers replacement for an occupied node and rejects invalid files before upload', async () => {
  const occupied = { ...node, data: { value: 'https://example.com/existing.png' } }
  await act(async () => root.render(createElement(CollaborationUpload, { node: occupied, view })))
  expect(container.querySelector('button')?.textContent).toBe('替换图片')
  await act(async () => root.render(createElement(CollaborationUpload, { node, view })))
  await act(async () => container.querySelector('button')!.click())
  mocked.validate.mockRejectedValue(new Error('文件格式不支持'))
  const input = container.querySelector('input')!
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'bad.png')] })
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
  expect(mocked.error).toHaveBeenCalledWith('文件格式不支持')
  expect(mocked.upload).not.toHaveBeenCalled()
})

it('rejects a local choice after the original lock has been replaced', async () => {
  await act(async () => root.render(createElement(CollaborationUpload, { node, view })))
  await act(async () => container.querySelector('button')!.click())
  const input = container.querySelector('input')!
  current.mockReturnValue(false)
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['file'], 'late.png')] })
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
  expect(mocked.error).toHaveBeenCalledWith('画布状态已变化')
  expect(mocked.material).not.toHaveBeenCalled()
  expect(mocked.upload).not.toHaveBeenCalled()
})
