// @vitest-environment jsdom
import { act, createElement, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { VideoProcessQuote, VideoProcessSession, VideoProcessState } from '../src/collaboration/videoProcess/VideoProcessControl'

vi.mock('@/components/canvasFlow/components/promptControl/ToolModal', () => ({ default: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/canvasFlow/customNode/tool/videoProcess/VideoProcessPromptModel', () => ({
  default: ({ onSend, onParamsChange, allowSend, caculatePoint, pointLoading, disabledReason, collaborationPrice }: {
    disabledReason?: string
    onSend(): void
    onParamsChange(v: object): void
    allowSend: boolean
    caculatePoint: number
    pointLoading: boolean
    collaborationPrice?: ReactNode
  }) => createElement('div', null, disabledReason && createElement('span', { role: 'tooltip' }, disabledReason),
    createElement('span', null, pointLoading ? '报价中' : collaborationPrice ?? String(caculatePoint)),
    createElement('button', { onClick: () => onParamsChange({ prompt: '新要求' }) }, '修改参数'),
    createElement('button', { onClick: onSend, disabled: !allowSend }, '发送')),
}))
import { VideoProcessControl } from '../src/collaboration/videoProcess/VideoProcessControl'

const quote: VideoProcessQuote = { canvas_version: '8', discounted_points: 7, original_points: 10, discount_applied: true,
  billing_account_id: '9', pricing_version: 'p', can_submit: true, block_reason: null, remaining_quota_points: 12,
  tool_type: 'VIDEO_PROCESS', node_id: 'tool' }
let state: VideoProcessState
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const close = vi.fn(async () => {})
const flush = vi.fn(async () => {})
const change = vi.fn()
const getQuote = vi.fn(async () => quote)
const submit = vi.fn(async (_quote: VideoProcessQuote) => {})
const session: VideoProcessSession = {
  recordActivity: vi.fn(), getState: () => state,
  subscribe: () => () => {},
  save: vi.fn(), quote: getQuote, submit, close, refresh: vi.fn(), reportError: vi.fn(),
}
const open = vi.fn(async () => session)
const render = (videoUrl = 'video', disabled = false, start = open, params = {}, single = true, canExecute = true) =>
  createElement(VideoProcessControl, { nodeId: 'tool', params, videoUrl, mediaInputs: [], status: '', disabled, canExecute, single, change, flush, open: start })
const button = (label: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.includes(label))!
const quoteCurrent = () => act(async () => { await vi.advanceTimersByTimeAsync(250) })

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks(); vi.useFakeTimers()
  state = { active: true, canEdit: true, canExecute: true, version: '8', params: { prompt: '' }, videoUrl: 'video', single: true }
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  await act(async () => root.render(createElement(StrictMode, null, render())))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('automatically displays the current price and sends without a confirmation dialog', async () => {
  expect(button('发送').disabled).toBe(true)
  await quoteCurrent()
  expect(container.textContent).toContain('7')
  expect(close).toHaveBeenCalledTimes(1)
  await act(async () => button('发送').click())
  expect(submit).toHaveBeenCalledExactlyOnceWith(quote)
  expect(close).toHaveBeenCalledTimes(2)
  expect(container.querySelector('[role=dialog]')).toBeNull()
})

it('disables sending without video or edit permission', async () => {
  await act(async () => root.render(render('')))
  await quoteCurrent()
  expect(button('发送').disabled).toBe(true)
  expect(container.querySelector('fieldset')!.disabled).toBe(false)
  expect(container.textContent).toContain('请连接视频节点')
  await act(async () => button('修改参数').click())
  expect(change).toHaveBeenCalledWith({ prompt: '新要求' })
  await act(async () => root.render(render('video', true)))
  expect(container.querySelector('fieldset')!.disabled).toBe(true)
  expect(getQuote).not.toHaveBeenCalled()
})

it('retries a failed save and quote with the same parameters without reselecting', async () => {
  flush.mockRejectedValueOnce(new Error('保存失败'))
  await quoteCurrent()
  expect(open).not.toHaveBeenCalled()
  expect(container.textContent).toContain('保存失败')
  await act(async () => button('重新试算').click())
  await quoteCurrent()
  expect(flush.mock.invocationCallOrder.at(-1)!).toBeLessThan(open.mock.invocationCallOrder[0])
  expect(container.textContent).toContain('7')
})

it('shows a rejected membership only above the disabled send control', async () => {
  const message = '画布拥有者会员暂不支持此工具'
  getQuote.mockRejectedValueOnce(new Error(message))
  await quoteCurrent()
  expect(container.querySelector('[role=tooltip]')?.textContent).toBe(message)
  expect(container.textContent?.split(message)).toHaveLength(2)
  expect(container.querySelector('[role=alert]')).toBeNull()
  expect(button('重新试算')).toBeDefined()
  expect(button('发送').disabled).toBe(true)
  await act(async () => root.render(render('video', false, open, { modelId: 'other' })))
  await quoteCurrent()
  expect(container.querySelector('[role=tooltip]')).toBeNull()
  expect(button('发送').disabled).toBe(false)
})

it('keeps parameters editable without execute permission and does not quote', async () => {
  await act(async () => root.render(render('video', false, open, {}, true, false)))
  await quoteCurrent()
  expect(getQuote).not.toHaveBeenCalled()
  expect(button('发送').disabled).toBe(true)
  expect(container.querySelector('fieldset')!.disabled).toBe(false)
  await act(async () => button('修改参数').click())
  expect(change).toHaveBeenCalledWith({ prompt: '新要求' })
})

it('only requires a single source for models that require it', async () => {
  await act(async () => root.render(render('video', false, open, { modelId: 'seedance-2.5' }, false)))
  await quoteCurrent()
  expect(getQuote).toHaveBeenCalledTimes(1)
  await act(async () => root.render(render('video', false, open, { modelId: 'happywan' }, false)))
  await quoteCurrent()
  expect(getQuote).toHaveBeenCalledTimes(1)
  expect(container.textContent).toContain('请只连接一个有效的原视频')
  expect(button('发送').disabled).toBe(true)
})

it('rechecks version and price after the user clicks send', async () => {
  await quoteCurrent()
  state = { ...state, version: '9' }
  await act(async () => button('发送').click())
  expect(submit).not.toHaveBeenCalled()
  expect(container.textContent).toContain('重新试算')
  state = { ...state, version: '8' }
  await act(async () => button('重新试算').click())
  await quoteCurrent()
  expect(button('发送').disabled).toBe(false)
  await act(async () => button('发送').click())
  expect(submit).toHaveBeenCalledExactlyOnceWith(quote)
})

it('does not use an earlier quote after parameters change', async () => {
  let finish!: (value: VideoProcessQuote) => void
  getQuote.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  await quoteCurrent()
  await act(async () => root.render(render('video', false, open, { prompt: '新要求' })))
  await act(async () => finish(quote))
  expect(button('发送').disabled).toBe(true)
  await quoteCurrent()
  expect(button('发送').disabled).toBe(false)
})

it('closes a session that opens after the panel unmounts', async () => {
  let finish!: (value: VideoProcessSession) => void
  const opening = new Promise<VideoProcessSession>((resolve) => { finish = resolve })
  await act(async () => root.render(render('video', false, () => opening)))
  await quoteCurrent()
  await act(async () => root.render(createElement('div')))
  await act(async () => finish(session))
  expect(close).toHaveBeenCalledTimes(1)
})

it('does not submit if the controls unmount while the final quote is pending', async () => {
  await quoteCurrent()
  let finish!: (value: VideoProcessQuote) => void
  getQuote.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  await act(async () => button('发送').click())
  await act(async () => root.render(createElement('div')))
  await act(async () => finish(quote))
  expect(submit).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(2)
})
