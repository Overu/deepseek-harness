import { useEffect, useId } from 'react'
import { createPortal } from 'react-dom'
import type { LayerRegionRect } from './imageLayoutParams'
import { getLayerRegionCropStyle, type getLayerRegionPreviewLayout } from './layerRegionHoverGeometry'

export interface LayerRegionHoverTarget {
  anchor: HTMLElement
  sourceImage: string
  name: string
  rect: LayerRegionRect
  /** 定位完成时的视口快照，滚动或缩放会使它失效。 */
  layout: NonNullable<ReturnType<typeof getLayerRegionPreviewLayout>>
}

interface LayerRegionHoverPreviewProps {
  target: LayerRegionHoverTarget
  onClose: (anchor: HTMLElement) => void
}

/** 只展示裁剪结果，浮层不接管标签焦点或画布的指针手势。 */
export default function LayerRegionHoverPreview({ target, onClose }: LayerRegionHoverPreviewProps) {
  const id = useId()
  const { anchor } = target

  useEffect(() => {
    const win = anchor.ownerDocument.defaultView
    const viewport = win?.visualViewport
    const close = () => onClose(anchor)
    const existingDescription = anchor.getAttribute('aria-describedby')
    anchor.setAttribute('aria-describedby', existingDescription ? `${existingDescription} ${id}` : id)
    win?.addEventListener('scroll', close, { capture: true, passive: true })
    win?.addEventListener('wheel', close, { capture: true, passive: true })
    win?.addEventListener('resize', close)
    win?.addEventListener('blur', close)
    viewport?.addEventListener('scroll', close)
    viewport?.addEventListener('resize', close)
    return () => {
      const otherDescriptions = anchor
        .getAttribute('aria-describedby')
        ?.split(/\s+/)
        .filter(value => value && value !== id)
      if (otherDescriptions?.length) anchor.setAttribute('aria-describedby', otherDescriptions.join(' '))
      else anchor.removeAttribute('aria-describedby')
      win?.removeEventListener('scroll', close, true)
      win?.removeEventListener('wheel', close, true)
      win?.removeEventListener('resize', close)
      win?.removeEventListener('blur', close)
      viewport?.removeEventListener('scroll', close)
      viewport?.removeEventListener('resize', close)
    }
  }, [anchor, id, onClose])

  // 挂到标签所在文档的 body，固定定位使用视口坐标，避开画布缩放和输入区滚动裁剪。
  return createPortal(
    <figure id={id} role='tooltip' className='pointer-events-none fixed z-[100] m-0 overflow-hidden rounded-xl shadow-xl [container-type:size]' style={target.layout}>
      <img
        src={target.sourceImage}
        alt=''
        draggable={false}
        className='absolute max-h-none max-w-none'
        style={getLayerRegionCropStyle(target.rect)}
        onError={() => onClose(anchor)}
      />
      <figcaption className='absolute inset-x-0 bottom-0 truncate bg-linear-to-b from-transparent to-black/80 px-[min(12px,10cqw)] pt-[min(36px,13cqh)] pb-[min(10px,8cqh)] text-xs font-medium text-white'>
        {target.name}
      </figcaption>
    </figure>,
    anchor.ownerDocument.body,
  )
}
