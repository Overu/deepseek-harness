import { Slider } from '@/components/ui/slider'
import { cn } from '@/lib/utils'
import { createAgentEditorDebounce } from '../../../../../../src/agent-editor-debounce'
import { markAgentEditorBusy } from '../../../../../../src/agent-edit-guard'
import { getCanvasViewBinding } from '../../../../../../src/canvas-service-binding'
import { useId, useCallback, useEffect, useMemo, useRef, useState } from 'react'

/** 与 ui/slider Thumb（h-4 w-4）一致；Radix 在两端会内收半个 thumb，气泡需同样补偿 */
const SLIDER_THUMB_SIZE_PX = 16
const SLIDER_COMMIT_DELAY_MS = 1000

function thumbCenterLeft(percent: number): string {
  const p = Math.min(100, Math.max(0, percent))
  return `calc(${p}% + ${(0.5 - p / 100) * SLIDER_THUMB_SIZE_PX}px)`
}

function parseFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value)
    return Number.isFinite(num) ? num : undefined
  }
  return undefined
}

function snapToStep(n: number, min: number, max: number, step: number): number {
  const clamped = Math.min(max, Math.max(min, n))
  if (!(step > 0)) return clamped
  const steps = Math.round((clamped - min) / step)
  return Math.min(max, Math.max(min, Number((min + steps * step).toPrecision(14))))
}

function countDigits(n: number): number {
  return String(Math.trunc(Math.abs(n))).length
}

interface NumberSliderControlProps {
  label: string
  value: number | undefined
  min?: number
  max?: number
  step?: number
  labelMuted?: boolean
  onChange: (value: number) => void
}

const NumberSliderControl = ({ label, value, min = 0, max = 100, step = 1, labelMuted, onChange }: NumberSliderControlProps) => {
  const editor = useId()
  const collaborative = !!getCanvasViewBinding()?.collaboration
  const safeMin = Number.isFinite(min) ? min : 0
  const safeMax = Number.isFinite(max) && max >= safeMin ? max : safeMin
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1
  const isSingle = safeMax <= safeMin

  const rawNum = parseFiniteNumber(value)
  const committed = snapToStep(rawNum ?? safeMin, safeMin, safeMax, safeStep)

  const [isFocused, setIsFocused] = useState(false)
  const [draft, setDraft] = useState(String(committed))
  const [localValue, setLocalValue] = useState(committed)
  const localValueRef = useRef(localValue)
  const committedRef = useRef(committed)
  const onChangeRef = useRef(onChange)
  localValueRef.current = localValue
  committedRef.current = committed
  onChangeRef.current = onChange

  const pendingCommitRef = useRef(false)

  type DebouncedCommit = ((next: number) => void | undefined) & {
    cancel: () => void
    flush: (next: number) => void | undefined
  }

  const debouncedCommit = useMemo(
    () =>
      createAgentEditorDebounce(editor, (next: number) => {
        pendingCommitRef.current = false
        onChangeRef.current(next)
      }, SLIDER_COMMIT_DELAY_MS) as DebouncedCommit,
    [editor],
  )

  useEffect(() => {
    if (pendingCommitRef.current) return
    setLocalValue(committed)
  }, [committed])

  useEffect(() => {
    if (!isFocused) {
      setDraft(String(localValue))
    }
  }, [localValue, isFocused])

  useEffect(() => {
    return () => {
      if (!collaborative && localValueRef.current !== committedRef.current) {
        debouncedCommit.flush(localValueRef.current)
      } else {
        debouncedCommit.cancel()
      }
      pendingCommitRef.current = false
      markAgentEditorBusy(editor, false)
    }
  }, [debouncedCommit, editor, collaborative])

  const inputMaxLength = Math.max(countDigits(safeMin), countDigits(safeMax), 1)
  const thumbPercent = isSingle ? 100 : ((localValue - safeMin) / (safeMax - safeMin)) * 100

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      if (/^-?\d*\.?\d*$/.test(e.target.value)) setDraft(e.target.value)
    },
    [inputMaxLength],
  )

  const handleInputBlur = useCallback(() => {
    setIsFocused(false)
    markAgentEditorBusy(editor, false)
    debouncedCommit.cancel()
    pendingCommitRef.current = false

    const parsed = Number(draft)
    const next = draft === '' || Number.isNaN(parsed) ? committed : snapToStep(parsed, safeMin, safeMax, safeStep)

    setLocalValue(next)
    setDraft(String(next))
    if (next !== committed) {
      onChange(next)
    }
  }, [draft, committed, onChange, debouncedCommit, safeMin, safeMax, safeStep, editor])

  const handleInputKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.stopPropagation()
    }
  }, [])

  const handleSliderChange = useCallback(
    (next: number[]) => {
      const snapped = snapToStep(next[0], safeMin, safeMax, safeStep)
      setLocalValue(snapped)
      if (!isFocused) {
        setDraft(String(snapped))
      }
      if (collaborative) {
        onChangeRef.current(snapped)
      } else if (snapped !== committedRef.current) {
        pendingCommitRef.current = true
        debouncedCommit(snapped)
      } else {
        debouncedCommit.cancel()
        pendingCommitRef.current = false
      }
    },
    [safeMin, safeMax, safeStep, isFocused, debouncedCommit, collaborative],
  )

  return (
    <div className='flex flex-col gap-2'>
      <div className={cn('text-sm font-medium', labelMuted ? 'text-[color:hsl(var(--text-tertiary))]' : 'text-[color:hsl(var(--text-secondary))]')}>{label}</div>
      <div className='flex items-center gap-3'>
        <div className='relative min-w-0 flex-1 pt-5 pb-1'>
          <div className='pointer-events-none absolute top-0 z-10 -translate-x-1/2' style={{ left: thumbCenterLeft(thumbPercent) }}>
            <div className='relative rounded bg-popover px-1.5 py-0.5 text-xs tabular-nums text-foreground shadow-sm border border-outline-default dark:border-divider'>
              {localValue}
              <span className='absolute left-1/2 top-full -translate-x-1/2 border-4 border-transparent border-t-outline-default dark:border-t-popover' />
            </div>
          </div>
          {isSingle ? (
            <Slider className='nodrag nowheel' value={[1]} min={0} max={1} step={1} disabled />
          ) : (
            <Slider className='nodrag nowheel' value={[localValue]} min={safeMin} max={safeMax} step={safeStep} onValueChange={handleSliderChange} />
          )}
          <div className='mt-1 flex justify-between text-xs text-[color:hsl(var(--text-tertiary))]'>
            <span>{safeMin}</span>
            <span>{safeMax}</span>
          </div>
        </div>
        <div className='flex h-9 shrink-0 items-center rounded-lg bg-fill px-2.5'>
          <input
            type='text'
            inputMode='decimal'
            aria-label={label}
            value={draft}
            className='nodrag bg-transparent text-right text-sm tabular-nums text-foreground outline-none'
            style={{ width: `${Math.max(inputMaxLength, draft.length, 3)}ch` }}
            onFocus={() => { setIsFocused(true); markAgentEditorBusy(editor, true) }}
            onChange={handleInputChange}
            onBlur={handleInputBlur}
            onKeyDown={handleInputKeyDown}
          />
        </div>
      </div>
    </div>
  )
}

export default NumberSliderControl
