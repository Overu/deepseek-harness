// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

const fixture = vi.hoisted(() => ({ canvasId: 'canvas-a', requests: [] as Array<{ finish: (value: object) => void }> }))
vi.mock('../legacy/src/api/asset', () => ({ getAssetByFileUrl: () => new Promise(resolve => fixture.requests.push({ finish: resolve })) }))
vi.mock('../legacy/src/store/flowStore', () => ({ useFlowStore: (selector: (state: object) => unknown) => selector({ canvasId: fixture.canvasId, modelsMap: {} }) }))
vi.mock('../legacy/src/components/Asset/hooks/useFieldMapsFromModelsMap', () => ({ useFieldMapsFromModelsMap: () => ({ fieldChoicesMap: {}, fieldLabelsMap: {} }) }))
vi.mock('../legacy/src/components/Asset/AssetDetail/utils', () => ({ parseSourceParam: () => null }))
import { useCanvasAssetPreviewState } from '../legacy/src/components/canvasFlow/components/CanvasAssetPreview/useCanvasAssetPreviewState'

const url = 'https://assets.example/shared.png'
function Probe({ node }: { node: string }) {
  const { detailData, detailLoading } = useCanvasAssetPreviewState({ visible: true, nodeId: node, currentUrl: url })
  return createElement('div', null, detailLoading ? 'loading' : detailData?.assetName ?? 'empty')
}
let container: HTMLDivElement
let root: Root
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  fixture.canvasId = 'canvas-a'; fixture.requests.length = 0
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove() })
const render = async (node: string) => { await act(async () => root.render(createElement(Probe, { node }))) }

it('does not show another node or canvas response when the URL is reused', async () => {
  await render('first')
  await act(async () => fixture.requests[0].finish({ code: 'SUCCESS', data: { assetName: 'first detail' } }))
  expect(container.textContent).toBe('first detail')
  await render('second')
  expect(container.textContent).toBe('loading')
  fixture.canvasId = 'canvas-b'
  await render('second')
  await act(async () => fixture.requests[1].finish({ code: 'SUCCESS', data: { assetName: 'stale response' } }))
  expect(container.textContent).toBe('loading')
  await act(async () => fixture.requests[2].finish({ code: 'SUCCESS', data: { assetName: 'current detail' } }))
  expect(container.textContent).toBe('current detail')
})
