// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, createElement, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { isCanvasGifUrl, isCanvasImageLayerOutput, readCanvasNodePsdPreview } from '../legacy/src/utils/imageLayerPsd'

const fileUrl = 'https://assets.example/file.psd?token=1'
const coverUrl = 'https://assets.example/cover.png'
const layers = [{ slot: 2, url: 'https://assets.example/layer.png' }]
const data = () => ({ type: 'tool', value: coverUrl, params: { layerOutput: { slot: 'psd', state: 'ready', runId: 'run', taskId: 'task' }, __psd: { version: 1, fileUrl, coverUrl, taskId: 'task', previewLayers: layers } } })

it('reads the matching task and preserves layer slots', () => {
  expect(readCanvasNodePsdPreview(data())).toEqual({ fileUrl, coverUrl, previewLayers: layers })
  expect(isCanvasGifUrl('https://assets.example/a.GIF?version=1')).toBe(true)
  expect(isCanvasGifUrl('https://assets.example/a.gif.png')).toBe(false)
})
it('identifies ready image-layer outputs without changing ordinary images', () => {
  expect(isCanvasImageLayerOutput(data())).toBe(true)
  const layer = data()
  layer.params.layerOutput.slot = '0'
  expect(isCanvasImageLayerOutput(layer)).toBe(false)
  expect(isCanvasImageLayerOutput({ ...layer, params: { layerOutput: { ...layer.params.layerOutput, slot: 0 } } })).toBe(true)
  expect(isCanvasImageLayerOutput({ ...layer, params: { layerOutput: { ...layer.params.layerOutput, slot: 0, state: 'loading' } } })).toBe(false)
  expect(isCanvasImageLayerOutput({ type: 'upload', params: { layerOutput: { ...layer.params.layerOutput, slot: 0 } } })).toBe(false)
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
it('recognizes a shared PSD delivered without a cover or image value', () => {
  const shared = { ...data(), value: '', params: { ...data().params, __psd: { ...data().params.__psd, coverUrl: undefined as string | undefined, layerDeliveryVersion: 1 } } }
  expect(readCanvasNodePsdPreview(shared)).toEqual({ fileUrl, coverUrl: undefined, previewLayers: layers })
  shared.params.__psd.coverUrl = coverUrl
  expect(readCanvasNodePsdPreview(shared)).toBeUndefined()
  shared.params.__psd.coverUrl = ''
  expect(readCanvasNodePsdPreview(shared)).toBeUndefined()
  shared.params.__psd.coverUrl = undefined
  shared.params.__psd.layerDeliveryVersion = 2
  expect(readCanvasNodePsdPreview(shared)).toBeUndefined()
  shared.params.__psd.layerDeliveryVersion = 1
  shared.params.layerOutput.taskId = 'another'
  expect(readCanvasNodePsdPreview(shared)).toBeUndefined()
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

it('displays a local merged cover and clears it when a different PSD is unavailable', async () => {
  const { PsdCoverPreview } = await import('../legacy/src/components/canvasFlow/customNode/image/PsdCoverPreview')
  const original = 'https://assets.oss-cn-hangzhou.aliyuncs.com/layers.psd'
  const bytes = new Uint8Array(43)
  bytes.set([56, 66, 80, 83, 0, 1])
  bytes.set([0, 3, 0, 0, 0, 1, 0, 0, 0, 1, 0, 8, 0, 3], 12)
  bytes.set([27, 61, 89], 40)
  const fetchFile = vi.fn().mockResolvedValueOnce(new Response(bytes))
  const putImageData = vi.fn()
  vi.stubGlobal('fetch', fetchFile)
  vi.stubGlobal('ImageData', class { constructor(readonly data: Uint8ClampedArray) {} })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ putImageData } as CanvasRenderingContext2D))
  try {
    await act(async () => root.render(createElement(PsdCoverPreview, { fileUrl: original })))
    expect(fetchFile).toHaveBeenCalledWith(original, expect.objectContaining({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' }))
    expect([...putImageData.mock.calls[0][0].data]).toEqual([27, 61, 89, 255])
    expect(container.querySelector('canvas')?.hidden).toBe(false)
    await act(async () => root.render(createElement(PsdCoverPreview, { fileUrl })))
    expect(fetchFile.mock.calls[0][1].signal.aborted).toBe(true)
    expect(fetchFile).toHaveBeenCalledTimes(1)
    expect(container.querySelector('canvas')?.hidden).toBe(true)
    expect(container.textContent).toBe('预览 PSD')
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
