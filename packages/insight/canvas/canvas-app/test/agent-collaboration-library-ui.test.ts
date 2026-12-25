// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Node } from '@xyflow/react'
import type { CollaborationView, CollaborationViewState } from '../src/collaboration/view'

const mocked = vi.hoisted(() => ({
  binding: vi.fn(),
  material: vi.fn(),
  error: vi.fn(),
  callback: undefined as ((url: string) => void) | undefined,
  local: undefined as ((file: File) => Promise<void>) | undefined,
  validate: vi.fn(),
  upload: vi.fn(),
}))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: mocked.binding }))
vi.mock('../src/collaboration/uploads', () => ({ canvasUploadCopy: { uploading: '正在上传素材…' }, uploadCanvasMaterial: mocked.upload, validateCanvasMedia: mocked.validate }))
vi.mock('sonner', () => ({ toast: { error: mocked.error } }))
vi.mock('@/components/canvasFlow/components/uploadControl/UploadModal', () => ({
  default: ({
    allowLocal,
    accept,
    onOk,
    onCancel,
    onLocalFile,
  }: {
    allowLocal: boolean
    accept: string
    onOk: (url: string) => void
    onCancel: () => void
    onLocalFile?: (file: File) => Promise<void>
  }) => {
    mocked.callback = onOk
    mocked.local = onLocalFile
    return createElement('div', { role: 'dialog', 'data-type': accept, 'data-local': String(allowLocal) },
      createElement('button', { onClick: () => onOk('https://example.com/asset.png') }, '选择已有素材'),
      createElement('button', { onClick: () => onOk('javascript:alert(1)') }, '无效素材'),
      createElement('button', { onClick: onCancel }, '取消'))
  },
}))
import { CollaborationLibraryPicker } from '../src/collaboration/LibraryPicker'

let version = '1'
const state = { connected: true, canEdit: true, locked: true, selectedId: 'node-1', actorUserId: '42' } as CollaborationViewState
const view = {
  subscribe: () => () => {},
  getState: () => state,
  graph: {
    edit: () => {
      const opened = version
      return { recordActivity() {}, isCurrent: () => opened === version }
    },
  },
  material: mocked.material,
} as CollaborationView
const node = { id: 'node-1', type: 'image', position: { x: 0, y: 0 }, data: { value: 'https://example.com/original.png' } } satisfies Node
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  mocked.callback = undefined
  mocked.local = undefined
  mocked.validate.mockResolvedValue(undefined)
  mocked.upload.mockResolvedValue('https://example.com/uploaded.png')
  version = '1'
  Object.assign(state, { connected: true, canEdit: true, locked: true, selectedId: 'node-1', actorUserId: '42' })
  mocked.binding.mockReturnValue({ canvasId: '7', collaboration: view })
  mocked.material.mockImplementation(async (_node: string, resolve: (active: () => boolean) => Promise<string>) => resolve(() => true))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })

async function open() {
  await act(async () => root.render(createElement(CollaborationLibraryPicker, { node, view })))
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="从素材库选择"]')!.click())
}

it('selects an existing image using the native library without uploading or registering it', async () => {
  await open()
  expect(container.querySelector('[role=dialog]')?.getAttribute('data-local')).toBe('false')
  expect(container.querySelector('[role=dialog]')?.getAttribute('data-type')).toBe('image')
  await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === '选择已有素材')!.click())
  expect(mocked.material).toHaveBeenCalledOnce()
  expect(mocked.material.mock.calls[0][0]).toBe('node-1')
  expect(await mocked.material.mock.results[0].value).toBe('https://example.com/asset.png')
  expect(container.querySelector('[role=dialog]')).toBeNull()
})

it('rejects stale version, expired lock and malformed URLs without writing', async () => {
  await open()
  version = '2'
  const choose = () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === '选择已有素材')!.click()
  await act(async () => choose())
  expect(mocked.error).toHaveBeenLastCalledWith('画布或节点编辑权已变化，请重新选择节点后重试')
  version = '1'
  state.locked = false
  await act(async () => choose())
  expect(mocked.material).not.toHaveBeenCalled()
  state.locked = true
  await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === '无效素材')!.click())
  expect(mocked.error).toHaveBeenLastCalledWith('素材地址无效，请选择其他素材')
  expect(mocked.material).not.toHaveBeenCalled()
})

it('keeps the library open and reports an expired editing session', async () => {
  await open()
  mocked.material.mockImplementation(async (_node: string, resolve: (active: () => boolean) => Promise<string>) => resolve(() => false))
  await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === '选择已有素材')!.click())
  expect(mocked.error).toHaveBeenLastCalledWith('画布或节点编辑权已变化，请重新选择节点后重试')
  expect(container.querySelector('[role=dialog]')).not.toBeNull()
})

it('does not commit a delayed selection after the dialog has been cancelled', async () => {
  await open()
  const delayed = mocked.callback!
  await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === '取消')!.click())
  await act(async () => delayed('https://example.com/asset.png'))
  expect(mocked.material).not.toHaveBeenCalled()
  expect(mocked.error).toHaveBeenLastCalledWith('画布或节点编辑权已变化，请重新选择节点后重试')
})

it('does not commit a delayed selection after the selected-node toolbar is removed', async () => {
  await open()
  const delayed = mocked.callback!
  await act(async () => root.render(null))
  await act(async () => delayed('https://example.com/asset.png'))
  expect(mocked.material).not.toHaveBeenCalled()
})

it('opens the baseline upload dialog and commits a local file under the original edit', async () => {
  await act(async () => root.render(createElement(CollaborationLibraryPicker, { node, view, allowLocal: true, label: '上传' })))
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="上传"]')!.click())
  expect(container.querySelector('[role=dialog]')?.getAttribute('data-local')).toBe('true')
  const file = new File(['image'], 'sample.png', { type: 'image/png' })
  await act(async () => { await mocked.local!(file) })
  expect(mocked.validate).toHaveBeenCalledWith('image', file)
  expect(mocked.upload).toHaveBeenCalledOnce()
  expect(mocked.upload.mock.calls[0].slice(0, 5)).toEqual(['7', '42', 'node-1', 'image', file])
  expect(mocked.material).toHaveBeenCalledOnce()
  expect(container.querySelector('[role=dialog]')).toBeNull()
})

it('does not upload after the selected node version changes', async () => {
  await act(async () => root.render(createElement(CollaborationLibraryPicker, { node, view, allowLocal: true, label: '上传' })))
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="上传"]')!.click())
  version = '2'
  await act(async () => { await mocked.local!(new File(['image'], 'sample.png', { type: 'image/png' })) })
  expect(mocked.material).not.toHaveBeenCalled()
  expect(mocked.upload).not.toHaveBeenCalled()
  expect(mocked.error).toHaveBeenCalled()
})
