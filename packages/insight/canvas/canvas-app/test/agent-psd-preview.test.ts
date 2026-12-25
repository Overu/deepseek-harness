// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, createElement, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { isCanvasGifUrl, readCanvasNodePsdPreview } from '../legacy/src/utils/imageLayerPsd'

const fileUrl = 'https://assets.example/file.psd?token=1'
const coverUrl = 'https://assets.example/cover.png'
const layers = [{ slot: 2, url: 'https://assets.example/layer.png' }]
const data = () => ({ type: 'tool', value: coverUrl, params: { layerOutput: { slot: 'psd', state: 'ready', runId: 'run', taskId: 'task' }, __psd: { version: 1, fileUrl, coverUrl, taskId: 'task', previewLayers: layers } } })

it('reads the matching task and preserves layer slots', () => {
  expect(readCanvasNodePsdPreview(data())).toEqual({ fileUrl, coverUrl, previewLayers: layers })
  expect(isCanvasGifUrl('https://assets.example/a.GIF?version=1')).toBe(true)
  expect(isCanvasGifUrl('https://assets.example/a.gif.png')).toBe(false)
})
it('rejects mismatched node state, task and saved value', () => {
  const invalid = data(); invalid.params.layerOutput.taskId = 'another'
  expect(readCanvasNodePsdPreview(invalid)).toBeUndefined()
  invalid.params.layerOutput.taskId = 'task'; invalid.value = 'https://assets.example/another.png'
  expect(readCanvasNodePsdPreview(invalid)).toBeUndefined()
  invalid.value = coverUrl; invalid.params.layerOutput.state = 'loading'
  expect(readCanvasNodePsdPreview(invalid)).toBeUndefined()
  invalid.params.layerOutput.state = 'ready'; invalid.type = 'image'
  expect(readCanvasNodePsdPreview(invalid)).toBeUndefined()
})
it('drops invalid and duplicate layer slots and does not use the PSD original as an image', () => {
  const invalid = data(); invalid.params.__psd.previewLayers = [
    ...layers, ...layers, { slot: 0, url: fileUrl }, { slot: -1, url: coverUrl }, { slot: 1, url: 'https://user:pass@assets.example/layer.png' },
  ]
  expect(readCanvasNodePsdPreview(invalid)?.previewLayers).toEqual(layers)
})

const fixture = vi.hoisted(() => ({ lookup: vi.fn() }))
vi.mock('../legacy/src/store/flowStore', () => ({ useFlowStore: (selector: (state: object) => unknown) => selector({ nodes: [] }) }))
vi.mock('../legacy/src/components/canvasFlow/components/CanvasAssetPreview/useCanvasAssetPreviewState', () => ({ useCanvasAssetPreviewState: (args: unknown) => { fixture.lookup(args); return {} } }))
vi.mock('../legacy/src/components/Asset/AssetDetail/RightPanelSourceParams', () => ({ RightPanelSourceParams: () => null }))
vi.mock('../legacy/src/components/Asset/AssetDetail/toolSourceParamDisplay', () => ({ isToolSourceParam: () => false, resolveToolNodeName: () => '' }))
vi.mock('../legacy/src/components/Asset/util', () => ({ formatCreateTime: () => '', isGeneratedAsset: () => true, typeNumberLabelMap: {} }))
vi.mock('../legacy/src/components/Asset/AssetDetail/NavButtons', () => ({ NavButtons: () => null }))
vi.mock('../legacy/src/components/common/fileControl/AudioPlayer', () => ({ default: () => null }))
vi.mock('../legacy/src/utils', () => ({ isDesktopCanvas: () => true }))
vi.mock('../legacy/src/components/ui/dialog', () => {
  const Wrap = ({ children }: { children: ReactNode }) => children
  return { Dialog: Wrap, DialogPortal: Wrap, DialogContent: Wrap, DialogTitle: Wrap }
})
vi.mock('../legacy/src/components/common/filePreview', () => ({
  createFilePreviewItemsFromUrls: () => [], resolveFilePreviewType: () => 'image',
  FilePreviewStage: ({ item }: { item: { url: string; name: string } }) => createElement('div', { 'data-stage-url': item.url }, item.name),
  useFilePreviewController: ({ items }: { items: Array<{ id: string }> }) => {
    const [activeIndex, setActiveIndex] = useState(0)
    return {
      activeIndex,
      activeItem: items[activeIndex],
      setActiveIndex,
      goPrevious: () => {},
      goNext: () => {},
      markActiveItemReady: () => {},
      markActiveItemFailed: () => {},
    }
  },
}))
import CanvasAssetPreview from '../legacy/src/components/canvasFlow/components/CanvasAssetPreview'
let container: HTMLDivElement, root: Root
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  fixture.lookup.mockClear(); container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove() })
it('shows only saved cover and layers, without requesting PSD details', async () => {
  const psd = readCanvasNodePsdPreview(data())!
  await act(async () => root.render(createElement(CanvasAssetPreview, { visible: true, nodeId: 'node', urls: [fileUrl], psd, onClose: () => {} })))
  expect(container.querySelector('[data-stage-url]')?.getAttribute('data-stage-url')).toBe(coverUrl)
  expect(fixture.lookup).toHaveBeenLastCalledWith(expect.objectContaining({ visible: false, currentUrl: '' }))
  await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === '图层 3')!.click())
  expect(container.querySelector('[data-stage-url]')?.getAttribute('data-stage-url')).toBe(layers[0].url)
})
