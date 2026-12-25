// @vitest-environment jsdom
import { act, createElement, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { VideoProcessQuote, VideoProcessSession, VideoProcessState } from '../src/collaboration/videoProcess/VideoProcessControl'

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? createElement('div', { role: 'dialog' }, children) : null,
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
}))
vi.mock('@/components/canvasFlow/components/promptControl/ToolModal', () => ({ default: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/canvasFlow/customNode/tool/videoProcess/VideoProcessPromptModel', () => ({
  default: ({
    onSend,
    onParamsChange,
    allowSend,
    quoteBeforeSend,
  }: {
    onSend(): void
    onParamsChange(v: object): void
    allowSend: boolean
    quoteBeforeSend: boolean
  }) =>
    createElement('div', { 'data-quote': quoteBeforeSend }, createElement('button', { onClick: () => onParamsChange({ prompt: '新要求' }) }, '修改参数'),
      createElement('button', { onClick: onSend, disabled: !allowSend }, '发送')),
}))
import { VideoProcessControl } from '../src/collaboration/videoProcess/VideoProcessControl'

const quote: VideoProcessQuote = { canvas_version: '8', discounted_points: 7, original_points: 10, discount_applied: true,
  billing_account_id: '9', pricing_version: 'p', can_submit: true, block_reason: null, remaining_quota_points: 12,
  tool_type: 'VIDEO_PROCESS', node_id: 'tool' }
let state: VideoProcessState
let listeners: Set<() => void>
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const close = vi.fn(async () => {})
const flush = vi.fn(async () => {})
const change = vi.fn()
const getQuote = vi.fn(async () => quote)
const submit = vi.fn(async (_quote: VideoProcessQuote) => {})
const session: VideoProcessSession = {
  recordActivity: vi.fn(), getState: () => state,
  subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
  save: vi.fn(), quote: getQuote, submit, close, refresh: vi.fn(), reportError: vi.fn(),
}
const open = vi.fn(async () => session)
const render = (videoUrl = 'video', disabled = false, start = open) => createElement(VideoProcessControl, { nodeId: 'tool', params: {}, videoUrl, mediaInputs: [], status: '', disabled, change, flush, open: start })
const button = (label: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.includes(label))!

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks()
  listeners = new Set()
  state = { active: true, canEdit: true, canExecute: true, version: '8', params: { prompt: '' }, videoUrl: 'video', single: true }
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  await act(async () => root.render(createElement(StrictMode, null, render())))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })

it('renders the native editor immediately and routes parameter changes to the shared writer', async () => {
  expect(container.querySelector('[data-quote=true]')).not.toBeNull()
  expect(container.textContent).not.toContain('保存参数')
  await act(async () => button('修改参数').click())
  expect(change).toHaveBeenCalledExactlyOnceWith({ prompt: '新要求' })
  expect(open).not.toHaveBeenCalled()
})

it('disables the native send action without video or edit permission', async () => {
  await act(async () => root.render(render('')))
  expect(button('发送').disabled).toBe(true)
  await act(async () => root.render(render('video', true)))
  expect(container.querySelector('fieldset')!.disabled).toBe(true)
  expect(getQuote).not.toHaveBeenCalled()
})

it('flushes before acquiring a lease and quoting, and closes it once on cancel', async () => {
  await act(async () => button('发送').click())
  expect(flush).toHaveBeenCalledTimes(1)
  expect(open).toHaveBeenCalledTimes(1)
  expect(flush.mock.invocationCallOrder[0]).toBeLessThan(open.mock.invocationCallOrder[0])
  expect(open.mock.invocationCallOrder[0]).toBeLessThan(getQuote.mock.invocationCallOrder[0])
  expect(container.textContent).toContain('成员剩余额度 12')
  expect(submit).not.toHaveBeenCalled()
  await act(async () => button('取消').click())
  expect(close).toHaveBeenCalledTimes(1)
})

it('does not open or quote if the pending edit failed to save', async () => {
  flush.mockRejectedValueOnce(new Error('保存失败'))
  await act(async () => button('发送').click())
  expect(open).not.toHaveBeenCalled()
  expect(getQuote).not.toHaveBeenCalled()
  expect(container.textContent).toContain('保存失败')
})

it('prevents stale confirmation after a version change', async () => {
  await act(async () => button('发送').click())
  state = { ...state, version: '9' }
  await act(async () => { for (const listener of listeners) listener() })
  expect(button('确认使用').disabled).toBe(true)
  expect(submit).not.toHaveBeenCalled()
})

it('passes the displayed quote exactly once when the user confirms', async () => {
  await act(async () => button('发送').click())
  await act(async () => button('确认使用').click())
  expect(submit).toHaveBeenCalledExactlyOnceWith(quote)
  expect(close).toHaveBeenCalledTimes(1)
})

it('closes a lease that arrives after the panel unmounts', async () => {
  let finish!: (value: VideoProcessSession) => void
  const opening = new Promise<VideoProcessSession>((resolve) => { finish = resolve })
  await act(async () => root.render(render('video', false, () => opening)))
  await act(async () => button('发送').click())
  await act(async () => root.render(createElement('div')))
  await act(async () => finish(session))
  expect(close).toHaveBeenCalledTimes(1)
})
