// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import type { CollaborationViewState } from '../src/collaboration/view'

const fixture = vi.hoisted(() => ({ binding: undefined as { canvasId: string; collaboration: object } | undefined, node: { id: 'n', type: 'image', position: { x: 0, y: 0 }, data: {} } }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (select: (state: object) => unknown) => select({ nodes: [fixture.node] }) }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => fixture.binding }))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: () => null, DialogContent: () => null, DialogDescription: () => null, DialogTitle: () => null,
}))
vi.mock('@/components/canvasFlow/components/promptControl/SendButton', () => ({
  default: ({ collaborationPrice, allowSend, onClick }: { collaborationPrice?: ReactNode; allowSend: boolean; onClick(): void }) =>
    createElement('button', { disabled: !allowSend, onClick }, collaborationPrice),
}))
import { NativePromptSend } from '../legacy/src/components/canvasFlow/components/promptControl/NativePromptSend'

it('quotes without submitting, hides stale prices during a save and uses the next confirmed version', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let state = { actorUserId: '1', connected: true, synchronized: true, canExecute: true, canEdit: true, hasDraft: false,
    saving: false, conflict: false, locked: true, selectedId: 'n', occupancy: new Map() } as CollaborationViewState
  state = { ...state, occupancy: new Map([['n', { userId: '2', owned: false }]]) }
  let version = '4'
  let notify = () => {}
  let finishFirst!: (value: object) => void
  const first = new Promise<object>((resolve) => { finishFirst = resolve })
  const quote = vi.fn().mockReturnValueOnce(first).mockResolvedValue({ canvas_version: '5', discounted_points: 3, original_points: 7, discount_applied: true })
  const submit = vi.fn()
  const view = { subscribe: (listener: () => void) => { notify = listener; return () => {} }, getState: () => state,
    graph: { version: () => version }, generation: { estimate: quote, submit } }
  fixture.binding = { canvasId: '42', collaboration: view }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(NativePromptSend, {
      id: 'n', isExcute: false, allowSend: true, caculatePoint: 0, onClick: vi.fn(), pointLoading: false, flushPrompt: vi.fn(),
    }))))
    expect(quote).toHaveBeenCalledExactlyOnceWith('n')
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
    expect(host.querySelector('button')!.disabled).toBe(true)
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

it('refreshes a higher price at the same canvas version and accepts a second explicit send', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const state = { actorUserId: '1', connected: true, synchronized: true, canExecute: true, canEdit: true,
    saving: false, conflict: false, hasDraft: false, occupancy: new Map() }
  const fresh = { canvas_version: '4', discounted_points: 9, original_points: 9, billing_account_id: '1', can_submit: true }
  const estimate = vi.fn().mockResolvedValueOnce({ ...fresh, discounted_points: 3 }).mockResolvedValue(fresh)
  const submit = vi.fn()
  const view = { subscribe: () => () => {}, getState: () => state, graph: { version: () => '4' },
    generation: { estimate, quote: vi.fn().mockResolvedValue(fresh), submit } }
  fixture.binding = { canvasId: '42', collaboration: view }
  const client = new QueryClient()
  const host = document.createElement('div')
  const root = createRoot(host)
  const send = () => host.querySelector('button')!
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(NativePromptSend, {
      id: 'n', isExcute: false, allowSend: true, caculatePoint: 0, onClick: vi.fn(), pointLoading: false, flushPrompt: vi.fn(),
    }))))
    await vi.waitFor(() => expect(send().textContent).toBe('3'))
    await act(async () => send().click())
    expect(submit).not.toHaveBeenCalled()
    expect(estimate).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(send().textContent).toBe('9'))
    await act(async () => send().click())
    expect(submit).toHaveBeenCalledExactlyOnceWith(['n'], fresh)
  } finally { await act(async () => root.unmount()); client.clear(); fixture.binding = undefined; vi.unstubAllGlobals() }
})
