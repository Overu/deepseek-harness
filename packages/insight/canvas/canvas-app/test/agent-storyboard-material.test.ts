// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CollaborationView, NodeEdit } from '../src/collaboration/view'
import type { TableProtocol } from '@/components/canvasFlow/customNode/tool/storyboard/types'

const mocks = vi.hoisted(() => ({ binding: vi.fn(), validate: vi.fn(async () => {}), upload: vi.fn() }))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
}))
vi.mock('@/components/canvasFlow/components/uploadControl/HistoryUpload', () => ({ default: ({ onSelect }: { onSelect(url: string): void }) =>
  createElement('button', { onClick: () => onSelect('https://asset.example/item.png') }, '历史素材') }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: mocks.binding }))
vi.mock('../src/collaboration/nativeMedia', () => ({ validateCanvasMaterialUrl: (value: string) => value }))
vi.mock('../src/collaboration/error-message', () => ({ collaborationMessage: (error: Error) => error.message }))
vi.mock('../src/collaboration/uploads', () => ({
  canvasUploadAccept: { image: 'image/*', video: 'video/*', audio: 'audio/*' },
  canvasUploadCopy: { image: '上传图片', uploading: '正在上传素材', paused: '画布已变化' },
  validateCanvasMedia: mocks.validate, uploadCanvasMaterial: mocks.upload,
}))
import { StoryboardMaterialDialog } from '../legacy/src/components/canvasFlow/customNode/tool/storyboard/StoryboardMaterialDialog'

const table: TableProtocol = { columns: [{ field: 'a', title: '画面', width: 200 }], rowsHeight: [200], data: [{ a: { type: 'text', value: '原图' } }] }
let root: ReturnType<typeof createRoot>
let container: HTMLDivElement
let current: boolean
let save: ReturnType<typeof vi.fn>
let close: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  current = true; save = vi.fn(async () => []); close = vi.fn()
  mocks.validate.mockClear(); mocks.upload.mockReset()
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })
const render = async () => {
  const edit: NodeEdit = { version: '4', isCurrent: () => current, recordActivity: () => {}, save }
  const view = { getState: () => ({ actorUserId: '9', connected: true, canEdit: true, locked: true, selectedId: 'board' }) } as CollaborationView
  mocks.binding.mockReturnValue({ canvasId: '8', collaboration: view })
  await act(async () => root.render(createElement(StoryboardMaterialDialog, { view, nodeId: 'board',
    selection: { edit, actor: '9', location: { rowIndex: 0, field: 'a' }, kind: 'image', table }, close })))
}
const chooseHistory = async () => { await act(async () => container.querySelectorAll('button')[1].click()) }

it('saves a library selection against the captured node revision', async () => {
  await render()
  await chooseHistory()
  expect(save).toHaveBeenCalledWith({ type: 'configureTool', id: 'board', table: { ...table, data: [{ a: { type: 'image', value: 'https://asset.example/item.png' } }] } })
  expect(table.data[0].a.value).toBe('原图')
  expect(close).toHaveBeenCalledOnce()
})

it('does not write a library selection after the lease changes', async () => {
  await render()
  current = false
  await chooseHistory()
  expect(save).not.toHaveBeenCalled()
  expect(container.querySelector('[role=alert]')?.textContent).toBe('画布已变化')
})

it('does not write the upload result if the lease changes during upload', async () => {
  let resolveUpload: (url: string) => void = () => {}
  mocks.upload.mockImplementation(() => new Promise<string>((resolve) => { resolveUpload = resolve }))
  await render()
  const input = container.querySelector('input')!
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'x.png', { type: 'image/png' })] })
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
  expect(mocks.upload).toHaveBeenCalledOnce()
  current = false
  await act(async () => resolveUpload('https://asset.example/item.png'))
  expect(save).not.toHaveBeenCalled()
  expect(container.querySelector('[role=alert]')?.textContent).toBe('画布已变化')
})
