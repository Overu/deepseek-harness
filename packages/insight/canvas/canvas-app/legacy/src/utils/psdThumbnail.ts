/** Read the merged 8-bit RGB planes only. Skipping layer blocks keeps memory independent of the layer count. */
const maxBytes = 128 * 1024 * 1024
const maxPixels = 24_000_000
const previewEdge = 512

function invalid(): never {
  throw new RangeError('PSD 合成图不可用')
}

/** Expand a single PackBits scanline, rejecting packets that cross a row boundary. */
function unpack(input: Uint8Array, row: Uint8Array) {
  let x = 0
  for (let i = 0; i < input.length;) {
    const tag = input[i++]
    if (tag === 128) continue
    const count = tag < 128 ? tag + 1 : 257 - tag
    if (x + count > row.length || i >= input.length) invalid()
    if (tag < 128) {
      if (i + count > input.length) invalid()
      row.set(input.subarray(i, i + count), x)
      i += count
    } else row.fill(input[i++], x, x + count)
    x += count
  }
  if (x !== row.length) invalid()
}

/**
 * Sample the embedded PSD composite for local display, without creating a replacement asset.
 * @param response - Credential-free, cancellable response for the bound PSD original.
 * @returns An opaque RGB thumbnail of the stored composite, including its original matte.
 */
export async function psdThumbnail(response: Response) {
  if (!response.body) invalid()
  const reader = response.body.getReader()
  let chunk: Uint8Array = new Uint8Array()
  let remaining = maxBytes
  async function consume(length: number, into?: Uint8Array) {
    if (length > remaining) invalid()
    remaining -= length
    for (let offset = 0; offset < length;) {
      if (!chunk.length) {
        const next = await reader.read()
        if (next.done) invalid()
        chunk = next.value
      }
      const count = Math.min(chunk.length, length - offset)
      if (into) into.set(chunk.subarray(0, count), offset)
      chunk = chunk.subarray(count)
      offset += count
    }
  }
  async function read(length: number) {
    const bytes = new Uint8Array(length)
    await consume(length, bytes)
    return new DataView(bytes.buffer)
  }
  try {
    if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) invalid()
    const header = await read(26)
    const channels = header.getUint16(12)
    const h = header.getUint32(14), w = header.getUint32(18)
    if (header.getUint32(0) !== 0x38425053 || header.getUint16(4) !== 1 ||
        header.getUint16(22) !== 8 || header.getUint16(24) !== 3 || channels < 3 || channels > 56 ||
        !h || !w || h > 30000 || w > 30000 || h * w > maxPixels) invalid()
    // Color mode data, image resources, layer and mask information.
    for (let i = 0; i < 3; i++) await consume((await read(4)).getUint32(0))
    const compression = (await read(2)).getUint16(0)
    if (compression > 1) invalid()
    const sizes = compression === 1 ? await read(2 * channels * h) : undefined
    const scale = Math.min(1, previewEdge / Math.max(w, h))
    const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale))
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    const row = new Uint8Array(w)
    for (let channel = 0; channel < 3; channel++) {
      let skip = 0
      let y = 0
      for (let source = 0; source < h; source++) {
        const size = sizes ? sizes.getUint16(2 * (channel * h + source)) : w
        if (source !== Math.floor((y + 0.5) * h / height)) { skip += size; continue }
        if (skip) await consume(skip)
        skip = 0
        if (sizes) unpack(new Uint8Array((await read(size)).buffer), row)
        else await consume(w, row)
        for (let x = 0; x < width; x++)
          pixels[(y * width + x) * 4 + channel] = row[Math.floor((x + 0.5) * w / width)]
        y++
      }
      if (skip) await consume(skip)
    }
    return { pixels, width, height }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
