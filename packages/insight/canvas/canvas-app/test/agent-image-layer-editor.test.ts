// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Node } from '@xyflow/react'
import type { CollaborationView } from '../src/collaboration/view'

const fixture = vi.hoisted(() => ({
  nodes: [{ id: 'src', type: 'image', data: { value: 'https://example.test/source.png' } }],
  edges: [{ id: 'edge', source: 'src', target: 'node', sourceHandle: 'image_source', targetHandle: 'image_target' }],
  change: vi.fn(), connect: vi.fn(), read: vi.fn(), resize: vi.fn(), upload: vi.fn(), guard: vi.fn(),
}))
vi.mock('@xyflow/react', () => ({ Position: { Bottom: 'bottom' }, NodeToolbar: ({ children }: { children: ReactNode }) => createElement('div', null, children) }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (fn: (state: object) => unknown) => fn(fixture) }))
vi.mock('@/components/canvasFlow/components/nodeControl/ToolContent', () => ({ default: ({ onTryConnect }: { onTryConnect(): void }) => createElement('button', { onClick: onTryConnect }, '连接') }))
vi.mock('@/components/canvasFlow/components/nodeControl/ToolCornerActionButton', () => ({ default: ({ label, onClick }: { label: string; onClick(): void }) => createElement('button', { onClick }, label) }))
vi.mock('../src/collaboration/imageLayerControls/LayerPromptEditor', () => ({ default: () => createElement('div', null, '提示词编辑器') }))
vi.mock('../src/collaboration/imageLayerControls/LayerRegionPicker', () => ({ default: () => createElement('div', null, '框选') }))
vi.mock('../src/collaboration/imageLayerControls/imageLayoutParams', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/collaboration/imageLayerControls/imageLayoutParams')>()
  return { ...original, readImageLayeringSource: fixture.read }
})
vi.mock('../src/collaboration/imageLayerControls/imageLayerInputImage', () => ({ resizeImageByShortSide: fixture.resize }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
import { CollaborativeImageLayer } from '../src/collaboration/imageLayer'

const view = { graph: { parameterGuard: () => fixture.guard }, editors: { prepareLayer: fixture.upload } } as CollaborationView
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const node: Node = { id: 'node', type: 'imageLayoutTool', position: { x: 0, y: 0 }, selected: true, data: { params: { prompt: '旧提示词' } } }
const render = (editable = true, selected = true, params: unknown = node.data.params) =>
  root.render(
    createElement(CollaborativeImageLayer, {
      node: { ...node, selected, data: { params } },
      editable,
      view,
      change: fixture.change,
      onTryConnect: fixture.connect,
    }),
  )
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fixture.change.mockReset()
  fixture.connect.mockReset()
  fixture.read.mockReset()
  fixture.resize.mockReset()
  fixture.upload.mockReset()
  fixture.guard.mockReset()
  fixture.guard.mockReturnValue(true)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it('prepares the legacy prompt under the selected source and writes its dimensions', async () => {
  fixture.read.mockResolvedValue({ sourceImage: 'https://example.test/source.png', width: 1200, height: 800, shortside: 800 })
  await act(async () => render())
  expect(host.textContent).not.toContain('准备分层')
  expect(fixture.change).toHaveBeenCalledOnce()
  expect(fixture.resize).not.toHaveBeenCalled()
  expect(fixture.change).toHaveBeenCalledWith({ layerPrompt: expect.objectContaining({ inputNodeId: 'src', inputEdgeId: 'edge',
    sourcePreparation: { status: 'ready', width: 1200, height: 800 }, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '旧提示词' }] }] } }) })
})
it('discards image preparation if the node loses edit permission before dimensions return', async () => {
  let resolve!: (value: object) => void
  fixture.read.mockImplementation(() => new Promise((done) => { resolve = done }))
  await act(async () => render())
  await act(async () => render(false))
  await act(async () => resolve({ sourceImage: 'https://example.test/source.png', width: 1200, height: 800, shortside: 800 }))
  expect(fixture.change).not.toHaveBeenCalled()
})

it('automatically uploads an oversized image once and binds the original source', async () => {
  fixture.read.mockResolvedValueOnce({ sourceImage: 'https://example.test/source.png', width: 5000, height: 6000, shortside: 5000 })
    .mockResolvedValueOnce({ sourceImage: 'https://example.test/scaled.png', width: 4320, height: 5184, shortside: 4320 })
  fixture.upload.mockResolvedValue('https://example.test/scaled.png')
  fixture.resize.mockImplementation(async (_url, _limit, options) => (await options.upload(new File(['image'], 'scaled.png', { type: 'image/png' }))).url)
  await act(async () => render())
  expect(host.textContent).not.toContain('缩图并上传')
  expect(fixture.upload).toHaveBeenCalledOnce()
  expect(fixture.upload).toHaveBeenCalledWith('node', 'https://example.test/source.png', expect.any(File))
  expect(fixture.change).toHaveBeenCalledWith({ layerPrompt: expect.objectContaining({ sourceImage: 'https://example.test/scaled.png',
    inputSourceImage: 'https://example.test/source.png', sourcePreparation: { status: 'ready', width: 4320, height: 5184 } }) })
})

it('only prepares selected editable layers and retries failed reads on request', async () => {
  fixture.read.mockRejectedValueOnce(new Error('读取原图尺寸超时'))
    .mockResolvedValue({ sourceImage: fixture.nodes[0].data.value, width: 800, height: 800, shortside: 800 })
  await act(async () => render(true, false))
  await act(async () => render(false))
  expect(fixture.read).not.toHaveBeenCalled()
  await act(async () => render())
  expect(host.textContent).toContain('读取原图尺寸超时')
  expect(fixture.read).toHaveBeenCalledOnce()
  expect(fixture.change).not.toHaveBeenCalled()
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === '重试准备图片')!.click())
  expect(host.querySelector('[role=alert]')).toBeNull()
  expect(fixture.change).toHaveBeenCalledOnce()
})

it('ignores the previous read after the node is deselected and reselected', async () => {
  const first = Promise.withResolvers<object>()
  const image = { sourceImage: fixture.nodes[0].data.value, width: 800, height: 800, shortside: 800 }
  fixture.read.mockReturnValueOnce(first.promise).mockResolvedValue(image)
  await act(async () => render())
  await act(async () => render(true, false))
  await act(async () => render())
  await act(async () => first.resolve(image))
  expect(fixture.change).toHaveBeenCalledOnce()
})

it('does not restart a shared resize while the upload temporarily locks editing', async () => {
  const uploaded = Promise.withResolvers<string>()
  const started = Promise.withResolvers<void>()
  fixture.read.mockResolvedValueOnce({ sourceImage: fixture.nodes[0].data.value, width: 5000, height: 6000, shortside: 5000 })
    .mockResolvedValueOnce({ sourceImage: 'https://example.test/scaled.png', width: 4320, height: 5184, shortside: 4320 })
  fixture.upload.mockImplementation(() => { started.resolve(); return uploaded.promise })
  fixture.resize.mockImplementation(async (_url, _limit, options) => (await options.upload(new File(['image'], 'scaled.png'))).url)
  await act(async () => render())
  await started.promise
  await act(async () => render(false))
  await act(async () => render())
  await act(async () => uploaded.resolve('https://example.test/scaled.png'))
  expect(fixture.upload).toHaveBeenCalledOnce()
  expect(fixture.change).toHaveBeenCalledOnce()
})

it('requires clearing old regions before preparing a replacement and preserves the prompt', async () => {
  const text = { type: 'text', text: '保留正文' }
  const region = { type: 'layerRegion', attrs: { id: 'old', rect: { x: 0, y: 0, width: 0.5, height: 0.5 } } }
  const layerPrompt = { version: 1, sourceImage: 'https://example.test/old.png',
    doc: { type: 'doc', content: [{ type: 'paragraph', content: [text, region] }] } }
  fixture.read.mockResolvedValue({ sourceImage: fixture.nodes[0].data.value, width: 800, height: 800, shortside: 800 })
  await act(async () => render(true, true, { layerPrompt }))
  expect(fixture.read).not.toHaveBeenCalled()
  expect(fixture.change).not.toHaveBeenCalled()
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === '清除旧选区')!.click())
  expect(fixture.change).toHaveBeenCalledWith({ layerPrompt: expect.objectContaining({
    sourceImage: fixture.nodes[0].data.value, doc: { type: 'doc', content: [{ type: 'paragraph', content: [text] }] },
  }) })
})
