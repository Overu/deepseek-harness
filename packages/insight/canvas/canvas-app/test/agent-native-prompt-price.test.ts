// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import type { CollaborationViewState } from '../src/collaboration/view'

const fixture = vi.hoisted(() => ({ binding: undefined as { canvasId: string; collaboration: object } | undefined, node: { id: 'n', type: 'image', position: { x: 0, y: 0 }, data: {} } }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (select: (state: object) => unknown) => select({ nodes: [fixture.node] }) }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => fixture.binding }))
vi.mock('../src/collaboration/RunControls', () => ({ CollaborationRunControls: ({ renderTrigger }: { renderTrigger(enabled: boolean, busy: boolean, quote: () => void): ReactNode }) => renderTrigger(true, false, () => {}) }))
vi.mock('@/components/canvasFlow/components/promptControl/SendButton', () => ({ default: ({ collaborationPrice }: { collaborationPrice?: ReactNode }) => createElement('div', null, collaborationPrice) }))
import { NativePromptSend } from '../legacy/src/components/canvasFlow/components/promptControl/NativePromptSend'

it('quotes without submitting, hides stale prices during a save and uses the next confirmed version', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let state = { actorUserId: '1', connected: true, synchronized: true, canExecute: true, canEdit: true, hasDraft: false,
    saving: false, conflict: false, locked: true, selectedId: 'n', occupancy: new Map() } as CollaborationViewState
  let version = '4'
  let notify = () => {}
  let finishFirst!: (value: object) => void
  const first = new Promise<object>((resolve) => { finishFirst = resolve })
  const quote = vi.fn().mockReturnValueOnce(first).mockResolvedValue({ canvas_version: '5', discounted_points: 3, original_points: 7, discount_applied: true })
  const submit = vi.fn()
  const view = { subscribe: (listener: () => void) => { notify = listener; return () => {} }, getState: () => state,
    graph: { version: () => version }, generation: { quote, submit } }
  fixture.binding = { canvasId: '42', collaboration: view }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(NativePromptSend, {
      id: 'n', isExcute: false, allowSend: true, caculatePoint: 0, onClick: vi.fn(), pointLoading: false, flushPrompt: vi.fn(),
    }))))
    expect(quote).toHaveBeenCalledExactlyOnceWith(['n'])
    expect(host.querySelector('[aria-label="正在试算赛点"]')).not.toBeNull()
    state = { ...state, saving: true }
    await act(async () => notify())
    await act(async () => finishFirst({ canvas_version: '4', discounted_points: 123, original_points: 123, discount_applied: false }))
    expect(host.textContent).not.toContain('123')
    version = '5'
    state = { ...state, saving: false }
    await act(async () => notify())
    await vi.waitFor(() => expect(host.textContent).toContain('3'))
    expect(host.textContent).toContain('7')
    expect(quote).toHaveBeenCalledTimes(2)
    quote.mockRejectedValueOnce(new Error('offline'))
    version = '6'
    state = { ...state }
    await act(async () => notify())
    await vi.waitFor(() => expect(host.textContent).toBe('—'))
    expect(host.querySelector('[aria-label="正在试算赛点"]')).toBeNull()
    expect(host.querySelector('[aria-label^="报价失败"]')).not.toBeNull()
    expect(submit).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); client.clear(); fixture.binding = undefined; vi.unstubAllGlobals() }
})
