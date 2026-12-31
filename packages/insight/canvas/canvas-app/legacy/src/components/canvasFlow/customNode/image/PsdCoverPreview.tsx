import { useEffect, useRef, useState } from 'react'
import { psdThumbnail } from '@/utils/psdThumbnail'

/** Render a missing PSD cover without changing the shared node or its download target.
 * @param props - Original URL from the verified layer result.
 * @returns A local thumbnail or the existing layer preview action.
 */
export function PsdCoverPreview({ fileUrl }: { fileUrl: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [rendered, setRendered] = useState<string>()
  const ready = rendered === fileUrl
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)])
    setRendered(undefined)
    async function render() {
      const url = new URL(fileUrl)
      if (url.protocol !== 'https:' || !url.hostname.endsWith('.aliyuncs.com') || url.port || url.username || url.password) return
      const response = await fetch(fileUrl, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' })
      const { pixels, width, height } = await psdThumbnail(response)
      const element = canvas.current
      if (signal.aborted || !element) return
      const context = element.getContext('2d')
      if (!context) return
      element.width = width
      element.height = height
      context.putImageData(new ImageData(pixels, width, height), 0, 0)
      setRendered(fileUrl)
    }
    void render().catch(() => {
      // A missing composite or unsupported format leaves the original layer preview available.
      if (!signal.aborted) setRendered(undefined)
    })
    return () => controller.abort()
  }, [fileUrl])
  return <>
    <canvas ref={canvas} hidden={!ready} aria-label='预览 PSD' className='h-full w-full rounded-2xl object-contain' />
    {!ready && '预览 PSD'}
  </>
}
