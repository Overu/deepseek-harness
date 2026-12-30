import { expect, it } from 'vitest'
import { psdThumbnail } from '@/utils/psdThumbnail'

function psd(compression: number, data: number[], width = 2, height = 1) {
  const header = new DataView(new ArrayBuffer(40))
  header.setUint32(0, 0x38425053)
  header.setUint16(4, 1)
  header.setUint16(12, 3)
  header.setUint32(14, height)
  header.setUint32(18, width)
  header.setUint16(22, 8)
  header.setUint16(24, 3)
  header.setUint16(38, compression)
  return new Uint8Array([...new Uint8Array(header.buffer), ...data])
}

it('reads the merged RGB planes across stream chunks, skipping layer content', async () => {
  const bytes = psd(0, [0, 0, 255, 0, 0, 127, 40, 23])
  bytes[37] = 2
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }))
  const result = await psdThumbnail(response)
  expect([...result.pixels]).toEqual([255, 0, 40, 255, 0, 127, 23, 255])
})

it('uses the RLE row table and honors literal, repeat and no-op packets', async () => {
  const bytes = psd(1, [0, 3, 0, 2, 0, 3, 1, 24, 48, 255, 32, 128, 255, 0])
  const result = await psdThumbnail(new Response(bytes))
  expect([...result.pixels]).toEqual([24, 32, 0, 255, 48, 32, 0, 255])
})

it('bounds the thumbnail and samples rows separately in each color plane', async () => {
  const data = [10, 20, 30].flatMap(value => Array(1024).fill(value))
  const result = await psdThumbnail(new Response(psd(0, data, 1, 1024)))
  expect([result.width, result.height]).toEqual([1, 512])
  expect([...result.pixels.slice(-4)]).toEqual([10, 20, 30, 255])
})

it.each([
  psd(2, []), psd(0, [1, 2]), psd(0, [], 10000, 10000),
  psd(1, [0, 2, 0, 2, 0, 2, 254, 34, 255, 34, 255, 34]),
  psd(1, [0, 2, 0, 2, 0, 2, 1, 34, 255, 34, 255, 34]),
])('leaves unsupported, oversized and corrupt files for the layer preview', async (bytes) => {
  await expect(psdThumbnail(new Response(bytes))).rejects.toThrow('PSD 合成图不可用')
})
