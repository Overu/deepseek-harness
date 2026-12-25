import { GripVertical, Minus } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Button } from '@/components/ui/button'
import { MAX_LAYER_REGIONS, MIN_LAYER_REGION_SIZE, getLayerImageRect, isLayerRegionRect, type LayerRegion, type LayerRegionRect } from './imageLayoutParams'

type Point = { x: number; y: number }
type Size = { width: number; height: number }
const corners = ['nw', 'ne', 'sw', 'se'] as const
const TAP_DISTANCE = 4
type Corner = (typeof corners)[number]
type Gesture = { pointerId: number; start: Point; clientStart: Point; dragged: boolean } & ({ kind: 'draw' } | { kind: 'move' | Corner; id: string; original: LayerRegionRect })

interface LayerRegionPickerProps {
  dimensions: Size
  regions: LayerRegion[]
  disabled?: boolean
  activeRegionId?: string | null
  onActiveRegionChange?: (id: string | null) => void
  /** 返回已写入提示词的新选区 ID，供覆盖层选中。 */
  onAddRegion: (rect: LayerRegionRect) => string | void
  onChangeRegion: (id: string, rect: LayerRegionRect) => void
  onRemoveRegion: (id: string) => void
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const isInsideImage = ({ x, y }: Point) => x >= 0 && x <= 1 && y >= 0 && y <= 1

/** 点按重叠区时优先最小框。同面积使用本次绘制顺序，已有框使用显示顺序。 */
function getRegionAtPoint(regions: LayerRegion[], { x, y }: Point, drawOrder: string[]): string | null {
  let id: string | null = null
  let area = Infinity
  let order = -1
  for (const { id: regionId, rect } of regions) {
    const size = rect.width * rect.height
    if (size > area || x < rect.x || x > rect.x + rect.width || y < rect.y || y > rect.y + rect.height) continue
    const regionOrder = drawOrder.indexOf(regionId)
    if (size === area && regionOrder < order) continue
    id = regionId
    area = size
    order = regionOrder
  }
  return id
}

const movedPointer = ({ clientStart }: Gesture, event: PointerEvent<HTMLDivElement>) =>
  Math.hypot(event.clientX - clientStart.x, event.clientY - clientStart.y) >= TAP_DISTANCE

/**
 * 将手势当前点换算为绘制、平移或缩放后的选区。
 * @param gesture 按下时记录的原点、操作类型及编辑已有框时的原矩形。
 * @param point 当前指针在原图中的归一化坐标，允许指针移出图片。
 * @returns 限制在图像内的草稿矩形。新建选区最终还要经过尺寸校验。
 */
function getGestureRect(gesture: Gesture, point: Point): LayerRegionRect {
  const { start, kind } = gesture
  const x = clamp(point.x, 0, 1)
  const y = clamp(point.y, 0, 1)
  if (kind === 'draw') return { x: Math.min(start.x, x), y: Math.min(start.y, y), width: Math.abs(x - start.x), height: Math.abs(y - start.y) }

  const { original } = gesture
  const deltaX = point.x - start.x
  const deltaY = point.y - start.y
  if (kind === 'move') {
    return { ...original, x: clamp(original.x + deltaX, 0, 1 - original.width), y: clamp(original.y + deltaY, 0, 1 - original.height) }
  }

  const right = original.x + original.width
  const bottom = original.y + original.height
  const left = kind.includes('w') ? clamp(original.x + deltaX, 0, right - MIN_LAYER_REGION_SIZE) : original.x
  const top = kind.includes('n') ? clamp(original.y + deltaY, 0, bottom - MIN_LAYER_REGION_SIZE) : original.y
  const nextRight = kind.includes('e') ? clamp(right + deltaX, left + MIN_LAYER_REGION_SIZE, 1) : right
  const nextBottom = kind.includes('s') ? clamp(bottom + deltaY, top + MIN_LAYER_REGION_SIZE, 1) : bottom
  return {
    x: left,
    y: top,
    width: left === original.x && nextRight === right ? original.width : nextRight - left,
    height: top === original.y && nextBottom === bottom ? original.height : nextBottom - top,
  }
}

export default function LayerRegionPicker({
  dimensions,
  regions,
  disabled = false,
  activeRegionId,
  onActiveRegionChange,
  onAddRegion,
  onChangeRegion,
  onRemoveRegion,
}: LayerRegionPickerProps) {
  const overlayRef = useRef<HTMLDivElement>(null)
  const gestureRef = useRef<Gesture | null>(null)
  const drawOrder = useRef<string[]>([])
  const [surface, setSurface] = useState<{ left: number; top: number; width: number; height: number; heightPx: number }>()
  const [draft, setDraft] = useState<{ id?: string; rect: LayerRegionRect }>()

  useLayoutEffect(() => {
    const overlay = overlayRef.current
    if (!overlay) return
    const measure = () => {
      const container = overlay.getBoundingClientRect()
      const content = getLayerImageRect(container, { width: dimensions.width, height: dimensions.height })
      if (content) {
        setSurface({
          left: (content.left - container.left) / container.width,
          top: (content.top - container.top) / container.height,
          width: content.width / container.width,
          height: content.height / container.height,
          heightPx: (overlay.clientHeight || container.height) * (content.height / container.height),
        })
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(overlay)
    return () => observer.disconnect()
  }, [dimensions.width, dimensions.height])

  const cancelGesture = useCallback(() => {
    const gesture = gestureRef.current
    if (!gesture) return
    gestureRef.current = null
    setDraft(undefined)
    if (overlayRef.current?.hasPointerCapture(gesture.pointerId)) overlayRef.current.releasePointerCapture(gesture.pointerId)
  }, [])

  useLayoutEffect(() => {
    if (disabled) cancelGesture()
  }, [cancelGesture, disabled])

  useLayoutEffect(() => {
    if (disabled) return
    const ownerDocument = overlayRef.current?.ownerDocument
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !gestureRef.current) return
      event.preventDefault()
      event.stopPropagation()
      cancelGesture()
    }
    // 绘制期间保留提示词焦点，使原选区和编辑器撤销位置持续有效。
    ownerDocument?.addEventListener('keydown', handleEscape, true)
    return () => ownerDocument?.removeEventListener('keydown', handleEscape, true)
  }, [cancelGesture, disabled])

  const getPoint = (event: PointerEvent<HTMLDivElement>): Point | undefined => {
    const rect = getLayerImageRect(event.currentTarget.getBoundingClientRect(), dimensions)
    return rect ? { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height } : undefined
  }

  /**
   * 在控制点或移动区开始编辑已有框，其余图像区域允许开始新框，包括其他选区内部。
   * @param event 覆盖层收到的主指针按下事件。
   * @returns 无返回值。有效手势捕获指针，编辑器文档在抬起时才更改。
   */
  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.stopPropagation()
    if (disabled || event.button !== 0 || gestureRef.current) return
    const point = getPoint(event)
    if (!point) return
    const control = (event.target as Element).closest<HTMLElement>('[data-layer-resize], [data-layer-region-move]')
    const id = control?.closest<HTMLElement>('[data-layer-region-id]')?.dataset.layerRegionId
    const region = id ? regions.find(item => item.id === id) : undefined
    const corner = control?.dataset.layerResize as Corner | undefined
    const start = { pointerId: event.pointerId, start: point, clientStart: { x: event.clientX, y: event.clientY }, dragged: false }
    if (region) {
      const kind = corner && corners.includes(corner) ? corner : 'move'
      gestureRef.current = { ...start, kind, id: region.id, original: region.rect }
      onActiveRegionChange?.(region.id)
    } else {
      if (!isInsideImage(point)) return
      gestureRef.current = { ...start, kind: 'draw' }
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  /**
   * 按当前绘制、移动或缩放手势更新覆盖层里的预览矩形。
   * @param event - 覆盖层收到的指针移动事件，包含指针 ID 和视口坐标。
   * @returns void。这里只更新临时图形，编辑器文档在手势结束时提交。
   */
  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current
    if (gesture?.pointerId !== event.pointerId || disabled) return
    event.stopPropagation()
    gesture.dragged ||= movedPointer(gesture, event)
    if (!gesture.dragged || (gesture.kind === 'draw' && regions.length >= MAX_LAYER_REGIONS)) return
    const point = getPoint(event)
    if (!point) return
    setDraft({ id: gesture.kind === 'draw' ? undefined : gesture.id, rect: getGestureRect(gesture, point) })
  }

  /**
   * 结束手势并清除临时矩形。点击仅选中已有框，有效拖动则向编辑器提交一次新建或坐标更新。
   * @param event - 抬起当前被捕获指针的事件，用于计算最终归一化坐标。
   * @returns void。新建成功时使用编辑器返回的 ID 激活选区，后续保存由文档变更调度。
   */
  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current
    if (gesture?.pointerId !== event.pointerId) return
    event.stopPropagation()
    const point = getPoint(event)
    cancelGesture()
    if (disabled || !point) return
    if (!gesture.dragged && !movedPointer(gesture, event)) {
      if (gesture.kind === 'draw') onActiveRegionChange?.(getRegionAtPoint(regions, point, drawOrder.current))
      return
    }
    const rect = getGestureRect(gesture, point)
    if (!isLayerRegionRect(rect)) return
    if (gesture.kind === 'draw') {
      if (regions.length >= MAX_LAYER_REGIONS) return
      const id = onAddRegion(rect)
      if (id) {
        drawOrder.current = [...drawOrder.current.filter(previous => regions.some(region => region.id === previous)), id]
        onActiveRegionChange?.(id)
      }
    } else if (
      rect.x !== gesture.original.x ||
      rect.y !== gesture.original.y ||
      rect.width !== gesture.original.width ||
      rect.height !== gesture.original.height
    ) {
      onChangeRegion(gesture.id, rect)
    }
  }

  const handlePointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (gestureRef.current?.pointerId !== event.pointerId) return
    cancelGesture()
  }

  /**
   * 通过选区 ID 通知编辑器删除对应的引用，并在需要时清除当前高亮。
   * @param id - 要删除的稳定选区 ID。
   * @returns void。有效删除会生成编辑器事务，由文档变更调度保存。
   */
  function handleRemoveRegion(id: string) {
    if (disabled || gestureRef.current) return
    onRemoveRegion(id)
    if (activeRegionId === id) onActiveRegionChange?.(null)
    overlayRef.current?.focus({ preventScroll: true })
  }

  const rectStyle = ({ x, y, width, height }: LayerRegionRect) => ({ left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` })
  return (
    <div
      ref={overlayRef}
      aria-label='在图片上框选图层'
      tabIndex={disabled ? undefined : 0}
      className={`absolute inset-0 z-20 nodrag nopan touch-none select-none ${disabled ? 'pointer-events-none' : 'cursor-crosshair'}`}
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handlePointerCancel}
    >
      {surface && (
        <div className='absolute' style={{ left: `${surface.left * 100}%`, top: `${surface.top * 100}%`, width: `${surface.width * 100}%`, height: `${surface.height * 100}%` }}>
          {!disabled && !regions.length && !draft && (
            <div className='absolute inset-0 grid place-items-center pointer-events-none'>
              <span className='rounded-lg bg-overlay px-3 py-2 text-sm text-on-media-foreground'>框选你想要拆分的物体</span>
            </div>
          )}
          {regions.map(({ id, rect }, index) => {
            const active = activeRegionId === id
            if (disabled && !active) return null
            const visibleRect = draft?.id === id ? draft.rect : rect
            const labelPosition = visibleRect.y * surface.heightPx < 36 ? 'top-2' : 'bottom-full mb-1'
            return (
              <div
                key={id}
                data-layer-region-id={id}
                className={`pointer-events-none absolute border-2 ring-1 ring-overlay ${active ? 'z-10 border-primary' : 'border-on-media-foreground'}`}
                style={rectStyle(visibleRect)}
              >
                {disabled ? (
                  <span className={`absolute left-0 whitespace-nowrap rounded-sm bg-overlay px-1 text-xs text-on-media-foreground ${labelPosition}`}>选区 {index + 1}</span>
                ) : (
                  <Button
                    type='button'
                    variant='ghost'
                    size='sm'
                    data-layer-region-move
                    aria-label={`选中选区 ${index + 1}，拖动可移动`}
                    aria-pressed={active}
                    className={`pointer-events-auto absolute left-0 h-7 cursor-move gap-1 rounded-sm border bg-overlay px-1.5 text-xs text-on-media-foreground hover:bg-overlay hover:text-on-media-foreground pointer-coarse:h-8 ${labelPosition} ${active ? 'border-primary' : 'border-on-media-border'}`}
                    onClick={() => onActiveRegionChange?.(id)}
                  >
                    <GripVertical aria-hidden='true' className='size-3' />
                    选区 {index + 1}
                  </Button>
                )}
                {!disabled && active && (
                  <>
                    <Button
                      type='button'
                      variant='ghost'
                      size='icon'
                      aria-label={`删除选区 ${index + 1}`}
                      className='pointer-events-auto absolute left-1/2 top-0 z-20 size-7 -translate-x-1/2 -translate-y-1/2 rounded-full bg-overlay text-on-media-foreground hover:bg-overlay hover:text-on-media-foreground pointer-coarse:size-8'
                      onPointerDown={event => event.stopPropagation()}
                      onPointerUp={event => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation()
                        handleRemoveRegion(id)
                      }}
                    >
                      <Minus className='size-3' />
                    </Button>
                    {corners.map(corner => (
                      <span
                        key={corner}
                        aria-hidden='true'
                        data-layer-resize={corner}
                        className='pointer-events-auto absolute z-10 grid size-7 place-items-center pointer-coarse:size-8'
                        style={{
                          ...(corner.includes('n') ? { top: 0 } : { bottom: 0 }),
                          ...(corner.includes('w') ? { left: 0 } : { right: 0 }),
                          transform: `translate(${corner.includes('w') ? '-50%' : '50%'}, ${corner.includes('n') ? '-50%' : '50%'})`,
                          cursor: `${corner}-resize`,
                        }}
                      >
                        <span className='size-2.5 rounded-sm border border-on-media-border bg-on-media-foreground' />
                      </span>
                    ))}
                  </>
                )}
              </div>
            )
          })}
          {draft && draft.id === undefined && (
            <div className='pointer-events-none absolute z-20 border-2 border-dashed border-primary bg-primary/10' style={rectStyle(draft.rect)} />
          )}
        </div>
      )}
    </div>
  )
}
