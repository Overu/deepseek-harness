import { readImageLayeringSource } from './imageLayoutParams'

const IMAGE_WORK_TIMEOUT = 10_000
const MAX_CANVAS_SIDE = 16_384
const MAX_CANVAS_PIXELS = 64_000_000

function assertNotAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('已取消图像处理', 'AbortError')
}

/** 只取消本次等待，不取消其他调用方共用的原尺寸读取。 */
function waitForImageWork<T>(work: Promise<T>, signal?: AbortSignal, timeoutMessage?: string): Promise<T> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      cleanup()
      reject(signal?.reason ?? new DOMException('已取消图像处理', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (timeoutMessage) {
      timer = setTimeout(() => {
        cleanup()
        reject(new Error(timeoutMessage))
      }, IMAGE_WORK_TIMEOUT)
    }
    work.then(
      (value) => {
        cleanup()
        if (signal?.aborted) onAbort()
        else resolve(value)
      },
      (error) => {
        cleanup()
        reject(error)
      },
    )
    if (signal?.aborted) onAbort()
  })
}

function parseHttpUrl(url: string) {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch (error) {
    void error
    throw new Error('请提供完整的 HTTP(S) 图片地址')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('仅支持 HTTP(S) 图片地址')
  return parsed
}

function resolveImageFormat(url: URL) {
  const extension = url.pathname.match(/\.(jpg|jpeg|png|webp)$/i)?.[0]
  if (!extension) throw new Error('超限图片须有 JPG、JPEG、PNG 或 WebP 后缀，其他格式暂不支持等比缩放')
  const suffix = extension.toLowerCase()
  const mime = suffix === '.jpg' || suffix === '.jpeg' ? 'image/jpeg' : suffix === '.png' ? 'image/png' : 'image/webp'
  return { extension, mime }
}

async function loadCanvasImage(url: string, signal?: AbortSignal) {
  assertNotAborted(signal)
  const image = new Image()
  image.crossOrigin = 'anonymous'
  let loaded = false
  try {
    const loading = new Promise<HTMLImageElement>((resolve, reject) => {
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error('无法读取可缩放的图片，请检查图片地址及跨域访问权限'))
      image.src = url
    })
    const result = await waitForImageWork(loading, signal, '读取可缩放图片超时')
    loaded = true
    return result
  } finally {
    image.onload = null
    image.onerror = null
    if (!loaded) image.removeAttribute('src')
  }
}

/**
 * 将分层入图按短边阈值等比缩小，复用现有上传服务返回远程地址。
 * @param sourceUrl 完整 HTTP(S) 原图地址，查询参数原样保留；未超限时直接返回此原始字符串。
 * @param maxShortSide 正的安全整数，单位像素。只有实际短边严格大于该值时才缩小，缩放后短边恰为该值。
 * @param options 可选取消信号及按画布范围绑定的上传器。取消只结束本次处理，不影响共享尺寸读取；已发出的上传仍可能在服务端完成。
 * @returns 未超限时返回原 URL，超限时返回上传服务提供的 HTTP(S) URL。输出整幅静态图，格式由 URL pathname 的 JPG/JPEG、PNG 或 WebP 后缀确定；File 保留原后缀大小写，OSS 地址沿用既有存储规则将后缀转为小写。
 * @throws 地址或阈值无效、超限图无受支持后缀、读取/跨域/编码超时、取消、尺寸异常、Canvas 超出资源上限、编码 MIME 回退或上传失败时拒绝；不会回退为超限原图。
 */
export async function resizeImageByShortSide(
  sourceUrl: string,
  maxShortSide: number,
  options: { signal?: AbortSignal; upload(file: File): Promise<{ url: string }> },
): Promise<string> {
  const parsed = parseHttpUrl(sourceUrl)
  if (!Number.isSafeInteger(maxShortSide) || maxShortSide < 1) throw new Error('图片短边阈值必须为正的安全整数')
  const signal = options?.signal
  assertNotAborted(signal)
  const source = await waitForImageWork(readImageLayeringSource(sourceUrl), signal)
  assertNotAborted(signal)
  if (source.shortside <= maxShortSide) return sourceUrl
  const { extension, mime } = resolveImageFormat(parsed)
  const image = await loadCanvasImage(sourceUrl, signal)
  let canvas: HTMLCanvasElement | undefined
  let file: File
  try {
    assertNotAborted(signal)
    const width = image.naturalWidth
    const height = image.naturalHeight
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) throw new Error('实际解码的图片尺寸无效')
    const shortside = Math.min(width, height)
    if (shortside <= maxShortSide) return sourceUrl
    const ratio = maxShortSide / shortside
    const targetWidth = width <= height ? maxShortSide : Math.round(width * ratio)
    const targetHeight = height <= width ? maxShortSide : Math.round(height * ratio)
    if (targetWidth > MAX_CANVAS_SIDE || targetHeight > MAX_CANVAS_SIDE || targetWidth * targetHeight > MAX_CANVAS_PIXELS) {
      throw new Error('等比缩放后的图片超过浏览器处理上限，请先使用较小图片')
    }
    canvas = document.createElement('canvas')
    canvas.width = targetWidth
    canvas.height = targetHeight
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器无法创建图片处理画布')
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, width, height, 0, 0, targetWidth, targetHeight)
    assertNotAborted(signal)
    const blob = await waitForImageWork(new Promise<Blob | null>(resolve => canvas!.toBlob(resolve, mime)), signal, '图片编码超时')
    if (!blob || blob.size === 0) throw new Error('图片编码失败，未生成有效文件')
    if (blob.type.toLowerCase() !== mime) throw new Error('浏览器不支持保持该图片格式，已停止上传')
    assertNotAborted(signal)
    file = new File([blob], `image-layer-input${extension}`, { type: mime })
  } finally {
    image.removeAttribute('src')
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
    }
  }
  assertNotAborted(signal)
  const result = await waitForImageWork(options.upload(file), signal)
  assertNotAborted(signal)
  parseHttpUrl(result.url)
  return result.url
}
