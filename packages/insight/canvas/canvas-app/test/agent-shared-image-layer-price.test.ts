// @vitest-environment jsdom
import { act, createElement, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeToolSession, NativeToolState } from '../src/collaboration/nativeToolRun'
import type { ToolQuote } from '../src/collaboration/toolRuns'

vi.mock('@/components/canvasFlow/components/promptControl/SendButton', () => ({
  default: ({ allowSend, caculatePoint, pointLoading, disabledReason, onClick, collaborationPrice }: {
    allowSend: boolean
    caculatePoint: number
    pointLoading: boolean
    disabledReason?: ReactNode
    collaborationPrice?: ReactNode
    onClick(): void
  }) => createElement('div', null, disabledReason && createElement('span', { role: 'tooltip' }, disabledReason),
    createElement('span', null, pointLoading ? '报价中' : collaborationPrice ?? String(caculatePoint)),
    createElement('button', { disabled: !allowSend, onClick }, '发送')),
}))
import { SharedImageLayerRunControl } from '../src/collaboration/SharedImageLayerRunControl'

const quote: ToolQuote = { canvas_version: '8', discounted_points: 7, original_points: 10, discount_applied: true,
  billing_account_id: '42', pricing_version: 'p', can_submit: true, block_reason: null, remaining_quota_points: 12,
  tool_type: 'IMAGE_LAYERING', node_id: 'tool' }
let state: NativeToolState
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const getQuote = vi.fn(async () => quote)
const submit = vi.fn(async (_quote: ToolQuote) => {})
const close = vi.fn(async () => {})
const session: NativeToolSession = { getState: () => state, subscribe: () => () => {}, quote: getQuote, submit, close,
  refresh: vi.fn(), recordActivity: vi.fn(), reportError: vi.fn() }
const open = vi.fn(async () => session)
const render = (quoteKey = 'source', disabled = false) => createElement(SharedImageLayerRunControl, { quoteKey, disabled, open })
const button = (label: string) => [...container.querySelectorAll('button')].find(item => item.textContent === label)!
const quoteCurrent = () => act(async () => { await vi.advanceTimersByTimeAsync(250) })

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks(); vi.useFakeTimers()
  state = { active: true, canExecute: true, version: '8' }
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  await act(async () => root.render(createElement(StrictMode, null, render())))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('shows the collaborator quote and sends directly after checking it again', async () => {
  expect(button('发送').disabled).toBe(true)
  await quoteCurrent()
  expect(container.textContent).toContain('7')
  expect(button('发送').disabled).toBe(false)
  await act(async () => button('发送').click())
  expect(getQuote).toHaveBeenCalledTimes(2)
  expect(submit).toHaveBeenCalledExactlyOnceWith(quote)
  expect(close).toHaveBeenCalledTimes(2)
  expect(container.querySelector('[role=dialog]')).toBeNull()
})

it('stops when the payer, price or canvas version changes before submission', async () => {
  await quoteCurrent()
  getQuote.mockResolvedValueOnce({ ...quote, billing_account_id: '43' })
  await act(async () => button('发送').click())
  expect(submit).not.toHaveBeenCalled()
  expect(container.textContent).toContain('重新试算')
  await act(async () => button('重新试算').click())
  await quoteCurrent()
  state = { ...state, version: '9' }
  await act(async () => button('发送').click())
  expect(submit).not.toHaveBeenCalled()
})

it('keeps rejected member quotas blocked and allows retrying a failed quote', async () => {
  getQuote.mockRejectedValueOnce(new Error('报价失败'))
  await quoteCurrent()
  expect(button('发送').disabled).toBe(true)
  expect(container.textContent).toContain('报价失败')
  getQuote.mockResolvedValueOnce({ ...quote, can_submit: false, block_reason: 'MEMBER_QUOTA_EXCEEDED' })
  await act(async () => button('重新试算').click())
  await quoteCurrent()
  expect(button('发送').disabled).toBe(true)
  expect(container.textContent).toContain('当前成员额度不足')
  expect(submit).not.toHaveBeenCalled()
})

it('discards earlier quotes after the input or edit permission changes', async () => {
  const pending = Promise.withResolvers<ToolQuote>()
  getQuote.mockReturnValueOnce(pending.promise)
  await quoteCurrent()
  await act(async () => root.render(render('replacement', true)))
  await act(async () => pending.resolve(quote))
  expect(button('发送').disabled).toBe(true)
  expect(close).toHaveBeenCalledOnce()
  await act(async () => root.render(render('replacement')))
  await quoteCurrent()
  expect(button('发送').disabled).toBe(false)
})

it('does not submit if permission changes while the final quote is pending', async () => {
  await quoteCurrent()
  const pending = Promise.withResolvers<ToolQuote>()
  getQuote.mockReturnValueOnce(pending.promise)
  await act(async () => button('发送').click())
  await act(async () => root.render(render('source', true)))
  await act(async () => pending.resolve(quote))
  expect(submit).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(2)
})

it('keeps a newer quote when an earlier submission finishes after the input changes', async () => {
  await quoteCurrent()
  const pending = Promise.withResolvers<ToolQuote>()
  getQuote.mockReturnValueOnce(pending.promise)
  await act(async () => button('发送').click())
  await act(async () => root.render(render('replacement')))
  await quoteCurrent()
  await act(async () => pending.resolve(quote))
  expect(submit).not.toHaveBeenCalled()
  expect(button('发送').disabled).toBe(false)
  expect(container.textContent).toContain('7')
  expect(container.textContent).not.toContain('画布或报价已变化')
})
