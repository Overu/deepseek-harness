/** Renderer observations must not turn missing lifecycle edges into zero durations. */
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, expect, it, vi } from 'vitest'
import { observeRendererPerformance, observeSessionLoads } from '../src/client/metrics.ts'
import type { InsightMetricInput } from '../src/telemetry-types.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('measures only observed loading-to-open transitions while the policy stays enabled', async () => {
  vi.useFakeTimers()
  const ctx = new Context()
  const id = 'session-load' as SessionId
  const list = createSnapshotStore({ ids: [id] })
  const state = createSnapshotStore<{ openState: 'cold' | 'loading' | 'open' | 'error'; blank: boolean }>({ openState: 'open', blank: false })
  ctx.provide('sessions', { list, binding: () => ({ session: state }) } as never)
  const report = vi.fn<(sample: InsightMetricInput) => void>()
  let enabled = true
  let version = 1
  observeSessionLoads(ctx, report, () => enabled, () => version)
  await Promise.resolve()
  expect(report).not.toHaveBeenCalled()
  state.set({ openState: 'loading', blank: false })
  vi.advanceTimersByTime(25)
  state.set({ openState: 'open', blank: false })
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'session_load_ms', value: 25, attributes: { mode: 'resume' } }))
  state.set({ openState: 'loading', blank: true })
  state.set({ openState: 'error', blank: true })
  state.set({ openState: 'open', blank: true })
  state.set({ openState: 'loading', blank: false })
  enabled = false; version++
  enabled = true; version++
  state.set({ openState: 'open', blank: false })
  expect(report).toHaveBeenCalledOnce()
  await ctx.fiber.dispose()
  state.set({ openState: 'loading', blank: false })
  state.set({ openState: 'open', blank: false })
  expect(report).toHaveBeenCalledOnce()
})

it('reports only low-FPS windows and stops sampling on disposal', () => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  let frame: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { frame = callback; return 5 }))
  const cancel = vi.fn()
  vi.stubGlobal('cancelAnimationFrame', cancel)
  const observer = vi.fn()
  vi.stubGlobal('PerformanceObserver', observer)
  const report = vi.fn<(sample: InsightMetricInput) => void>()
  const stop = observeRendererPerformance(1000, report, () => 'conversation', 30)
  frame?.(0); frame?.(50); frame?.(100); frame?.(200)
  vi.advanceTimersByTime(1000)
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name: 'render_fps_p50', value: 20, attributes: { route: 'conversation' },
  }))
  expect(observer).not.toHaveBeenCalled()
  stop()
  expect(cancel).toHaveBeenCalledWith(5)
  vi.advanceTimersByTime(1000)
  expect(report).toHaveBeenCalledOnce()
})

it.each([
  { threshold: 30, times: [0, 50, 75] },
  { threshold: 30, times: [0, 10, 20] },
  { threshold: 10, times: [0, 50, 100] },
])('does not report a median at or above the configured threshold $threshold', ({ threshold, times }) => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  let frame: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { frame = callback; return 5 }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const report = vi.fn<(sample: InsightMetricInput) => void>()
  const stop = observeRendererPerformance(1000, report, () => 'conversation', threshold)
  for (const time of times) frame?.(time)
  vi.advanceTimersByTime(1000)
  stop()
  expect(report).not.toHaveBeenCalled()
})

it('does not emit a false zero for missing frames or hidden renderers', () => {
  vi.useFakeTimers()
  const documentState = { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }
  vi.stubGlobal('document', documentState)
  vi.stubGlobal('requestAnimationFrame', undefined)
  const report = vi.fn<(sample: InsightMetricInput) => void>()
  const stop = observeRendererPerformance(1000, report, () => 'conversation', 30)
  vi.advanceTimersByTime(1000)
  documentState.hidden = true
  vi.advanceTimersByTime(1000)
  stop()
  expect(report).not.toHaveBeenCalled()
})
