import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cropAndUploadGridImage, getGridCropRects } from '@/components/canvasFlow/customNode/image/gridCropImage'

const privateUpload = vi.hoisted(() => vi.fn())
vi.mock('@/services/upload/uploadFile', () => ({ uploadFile: privateUpload }))

const draw = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob(['local']) })))
  vi.stubGlobal('Image', class {
    naturalWidth = 503
    naturalHeight = 302
    onload?: () => void
    set src(url: string) { if (url) queueMicrotask(() => this.onload?.()) }
  })
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ({ drawImage: draw, clearRect: vi.fn() }),
    toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob(['tile'], { type })),
  }) })
})
afterEach(() => vi.unstubAllGlobals())

it.each([[2, 2], [3, 3], [4, 4], [5, 3]])('draws the full odd-sized image and sends each %d × %d tile through the shared uploader', async (columns, rows) => {
  const tiles = getGridCropRects(503, 302, columns, rows)
  expect(tiles.reduce((sum, tile) => sum + tile.width * tile.height, 0)).toBe(503 * 302)
  const upload = vi.fn(async (file: File) => 'https://example.test/' + file.name)
  const results = await cropAndUploadGridImage({ url: 'https://example.test/image.png', sourceNodeId: 'n', columns, rows, signal: new AbortController().signal, upload })
  expect(results).toHaveLength(columns * rows)
  for (const tile of tiles) {
    expect(draw.mock.calls[tile.index].slice(1)).toEqual([tile.x, tile.y, tile.width, tile.height, 0, 0, tile.width, tile.height])
    expect(upload.mock.calls[tile.index][0].type).toBe('image/png')
    expect(results[tile.index].url).toBe(`https://example.test/grid-crop-n-${tile.row}-${tile.column}.png`)
  }
  expect(privateUpload).not.toHaveBeenCalled()
})

it('stops queued shared uploads when the first transfer loses the lease', async () => {
  const controller = new AbortController()
  const upload = vi.fn(async () => { controller.abort(); throw new Error('lease expired') })
  await expect(cropAndUploadGridImage({ url: 'https://example.test/image.png', sourceNodeId: 'n', columns: 2, rows: 2,
    signal: controller.signal, upload })).rejects.toThrow()
  expect(upload).toHaveBeenCalledOnce()
  expect(privateUpload).not.toHaveBeenCalled()
})
