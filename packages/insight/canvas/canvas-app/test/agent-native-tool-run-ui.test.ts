// @vitest-environment jsdom
import { act, createElement, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import type { NativeToolSession, NativeToolState } from '../src/collaboration/nativeToolRun'
import type { ToolQuote } from '../src/collaboration/toolRuns'

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? createElement('div', { role: 'dialog' }, children) : null,
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
}))
import { NativeToolRunControl } from '../src/collaboration/NativeToolRunControl'
const quote: ToolQuote = { canvas_version: '8', discounted_points: 0, original_points: 0, discount_applied: false,
  billing_account_id: '42', pricing_version: 'p', can_submit: true, block_reason: null, tool_type: 'IMAGE_UPSCALE', node_id: 'tool' }
let state: NativeToolState
let listeners: Set<() => void>
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const getQuote = vi.fn(async () => quote), submit = vi.fn(async (_quote: ToolQuote) => {}), close = vi.fn(async () => {})
const session: NativeToolSession = {
  getState: () => state,
  subscribe: (listener) => {
    listeners.add(listener); return () => listeners.delete(listener)
  },
  quote: getQuote, submit, close, refresh: vi.fn(), recordActivity: vi.fn(), reportError: vi.fn() }
const button = (label: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.includes(label))!
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks(); listeners = new Set(); state = { active: true, canExecute: true, version: '8' }
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  await act(async () => root.render(createElement(StrictMode, null, createElement(NativeToolRunControl, { open: async () => session }))))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })
it('asks for confirmation even at zero points and leaves the task unsubmitted on cancel', async () => {
  await act(async () => button('试算').click())
  expect(getQuote).toHaveBeenCalledTimes(1)
  expect(button('确认使用 0 赛点').disabled).toBe(false)
  expect(submit).not.toHaveBeenCalled()
  await act(async () => button('取消').click())
  expect(close).toHaveBeenCalledTimes(1)
  expect(submit).not.toHaveBeenCalled()
})
it('disables confirmation after a version change', async () => {
  await act(async () => button('试算').click())
  await act(async () => { state = { ...state, version: '9' }; listeners.forEach(listener => listener()) })
  expect(button('确认使用').disabled).toBe(true)
  expect(submit).not.toHaveBeenCalled()
})
it('submits only the displayed approved quote', async () => {
  await act(async () => button('试算').click())
  await act(async () => button('确认使用').click())
  expect(submit).toHaveBeenCalledExactlyOnceWith(quote)
  expect(close).toHaveBeenCalledTimes(1)
})

it('finishes the original confirmed submission when the panel closes mid-flight', async () => {
  let finish!: () => void
  submit.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
  await act(async () => button('试算').click())
  await act(async () => button('确认使用').click())
  await act(async () => root.render(null))
  expect(close).not.toHaveBeenCalled()
  await act(async () => finish())
  expect(close).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenCalledTimes(1)
})
