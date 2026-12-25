// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), scroll: undefined as (() => void) | undefined }))
vi.mock('@/api/asset', () => ({ fetchAssetList: mocks.fetch }))
vi.mock('@/hooks/useScroll', () => ({ useScroll: ({ callback }: { callback: () => void }) => { mocks.scroll = callback; return { sentinelRef: { current: null } } } }))
vi.mock('@/utils', () => ({ compressImage: (url: string) => url }))
vi.mock('@/components/common/MediaPreview', () => ({ default: () => null }))
vi.mock('@/components/common/SafeImage', () => ({ default: ({ src }: { src: string }) => createElement('img', { src, alt: '资产图片' }) }))
vi.mock('@/components/common/scrollGrid/NoMore', () => ({ default: () => null }))
vi.mock('@/components/common/scrollGrid/LoadMore', () => ({ default: () => null }))
vi.mock('@/components/common/scrollGrid/Empty', () => ({ default: ({ data }: { data: unknown[] }) => data.length ? null : createElement('span', null, '暂无素材') }))
vi.mock('@/components/Asset/components/AssetCardTags', () => ({ AssetCardTags: () => null }))
vi.mock('@/components/Asset/components/AssetVideoPreview', () => ({ AssetVideoPreview: () => null }))
vi.mock('@/components/common/BackToTopButton', () => ({ BackToTopButton: () => null }))
vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }))
import HistoryUpload from '../legacy/src/components/canvasFlow/components/uploadControl/HistoryUpload'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const onSelect = vi.fn()
const response = (id: number, type = 1, total = 1) => ({ data: { dataList: [{ id, type, fileUrl: `https://example.com/${id}` }], total } })
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  mocks.scroll = undefined
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })
const render = async (type: string) => { await act(async () => root.render(createElement(HistoryUpload, { type, onSelect }))) }
const retry = async () => { await act(async () => Array.from(container.querySelectorAll('button')).find(b => b.textContent === '重试')!.click()) }

it('reports a failed first page and retries without presenting an empty library', async () => {
  mocks.fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(response(1))
  await render('image')
  expect(container.querySelector('[role=alert]')?.textContent).toContain('加载素材失败')
  expect(container.textContent).not.toContain('暂无素材')
  await retry()
  expect(container.querySelector('[role=alert]')).toBeNull()
  expect(container.querySelector('img[alt="资产图片"]')?.getAttribute('src')).toBe('https://example.com/1')
  expect(mocks.fetch).toHaveBeenNthCalledWith(2, expect.objectContaining({ type: 1, pageIndex: 1 }))
})

it('does not let a stale success or failure replace a newly selected media type', async () => {
  const first = deferred<ReturnType<typeof response>>()
  const second = deferred<ReturnType<typeof response>>()
  mocks.fetch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValueOnce(response(3, 3))
  await render('image')
  await render('video')
  await render('audio')
  expect(mocks.fetch).toHaveBeenLastCalledWith(expect.objectContaining({ type: 3, pageIndex: 1 }))
  await act(async () => { first.resolve(response(1)); second.reject(new Error('late failure')); await Promise.allSettled([first.promise, second.promise]) })
  expect(container.querySelector('[role=alert]')).toBeNull()
  expect(container.querySelector('img[alt="asset"]')).not.toBeNull()
  expect(container.querySelector('img[alt="资产图片"]')).toBeNull()
})

it('retains loaded items when pagination fails and retries the failed page once', async () => {
  mocks.fetch.mockResolvedValueOnce(response(1, 1, 21)).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(response(2, 1, 21))
  await render('image')
  await act(async () => mocks.scroll!())
  expect(container.querySelector('[role=alert]')).not.toBeNull()
  expect(container.querySelectorAll('img[alt="资产图片"]')).toHaveLength(1)
  await retry()
  expect(container.querySelector('[role=alert]')).toBeNull()
  expect(container.querySelectorAll('img[alt="资产图片"]')).toHaveLength(2)
  expect(mocks.fetch).toHaveBeenLastCalledWith(expect.objectContaining({ pageIndex: 2 }))
})
