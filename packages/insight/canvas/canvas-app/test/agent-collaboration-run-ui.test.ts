// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Node } from '@xyflow/react'
import type { CollaborationView, CollaborationViewState } from '../src/collaboration/view'
import type { RunQuote } from '../src/collaboration/runs'

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? createElement('div', { role: 'dialog' }, children) : null,
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
}))
import { CollaborationRunControls } from '../src/collaboration/RunControls'

const quote: RunQuote = { original_points: 7, discounted_points: 5, discount_applied: true, canvas_version: '4',
  billing_account_id: '9', pricing_version: 'p', can_submit: true, remaining_quota_points: 30 }
let version: string
let state: CollaborationViewState
let notify: () => void
const actions = { quote: vi.fn(), submit: vi.fn(), refresh: vi.fn() }
const view = {
  subscribe: (listener: () => void) => { notify = listener; return () => {} },
  getState: () => state,
  graph: { version: () => version },
  generation: actions,
} as CollaborationView
const node = { id: 'n', type: 'image', position: { x: 0, y: 0 }, data: { type: 'generate' } } satisfies Node
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const button = (label: string) => [...container.querySelectorAll('button')].find(element => element.textContent?.includes(label))!

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  version = '4'
  state = { connected: true, synchronized: true, canExecute: true, canEdit: true, hasDraft: false, saving: false,
    conflict: false, occupancy: new Map(), runs: [] } as CollaborationViewState
  actions.quote.mockResolvedValue(quote)
  actions.submit.mockResolvedValue(undefined)
  actions.refresh.mockResolvedValue(undefined)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(createElement(CollaborationRunControls, { view, node })))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })

it('saves the draft, obtains a fresh quote and submits once without a second click', async () => {
  const beforeQuote = vi.fn(async () => {})
  await act(async () => root.render(createElement(CollaborationRunControls, { view, node, beforeQuote, displayedQuote: quote })))
  await act(async () => button('生成').click())
  expect(beforeQuote).toHaveBeenCalledBefore(actions.quote)
  expect(actions.quote).toHaveBeenCalledWith(['n'])
  expect(actions.submit).toHaveBeenCalledExactlyOnceWith(['n'], quote)
  expect(container.querySelector('[role=dialog]')).toBeNull()
})

it.each([{ discounted_points: 6 }, { billing_account_id: '10' }])('stops on a higher price or changed payer %#', async (change) => {
  const updated = { ...quote, ...change }
  const refreshPrice = vi.fn(() => root.render(createElement(CollaborationRunControls, { view, node, displayedQuote: updated })))
  await act(async () => root.render(createElement(CollaborationRunControls, { view, node, displayedQuote: quote, refreshPrice })))
  actions.quote.mockResolvedValue(updated)
  await act(async () => button('生成').click())
  expect(container.textContent).toContain('生成费用或付款账号已变化')
  expect(actions.submit).not.toHaveBeenCalled()
  expect(refreshPrice).toHaveBeenCalledTimes(1)
  await act(async () => button('生成').click())
  expect(actions.submit).toHaveBeenCalledExactlyOnceWith(['n'], updated)
})

it('rejects a delayed quote after the remote canvas changes and prevents duplicate quote requests', async () => {
  let finish!: (value: RunQuote) => void
  actions.quote.mockImplementation(() => new Promise<RunQuote>((resolve) => { finish = resolve }))
  await act(async () => { button('生成').click() })
  expect(button('请稍候').disabled).toBe(true)
  await act(async () => { button('请稍候').click() })
  expect(actions.quote).toHaveBeenCalledOnce()
  version = '5'
  await act(async () => finish(quote))
  expect(container.querySelector('[role=dialog]')).toBeNull()
  expect(container.textContent).toContain('画布或编辑权限已变化')
  expect(actions.submit).not.toHaveBeenCalled()
})

it.each([
  { connected: false }, { synchronized: false }, { canExecute: false }, { hasDraft: true }, { saving: true },
  { conflict: true }, { occupancy: new Map([['n', { userId: '3', owned: false }]]) },
  { runs: [{ nodeIds: ['n'], phase: 'unknown' }] },
])('blocks a new request when the canvas cannot safely execute %#', async (change) => {
  state = { ...state, ...change } as CollaborationViewState
  await act(async () => notify())
  expect(button('生成').disabled).toBe(true)
  expect(actions.quote).not.toHaveBeenCalled()
})

it('keeps an unconfirmed task visible and allows checking the original task', async () => {
  state = { ...state, runs: [{ nodeIds: ['n'], phase: 'unknown' }] }
  await act(async () => notify())
  expect(container.textContent).toContain('生成结果待确认')
  await act(async () => button('查询原任务').click())
  expect(actions.refresh).toHaveBeenCalledOnce()
  expect(actions.submit).not.toHaveBeenCalled()
})

it('reports a refused quote without submitting', async () => {
  actions.quote.mockResolvedValue({ ...quote, can_submit: false, block_reason: 'MEMBER_QUOTA_EXCEEDED' })
  await act(async () => button('生成').click())
  expect(container.textContent).toContain('当前成员额度不足')
  expect(container.querySelector('[role=dialog]')).toBeNull()
  expect(actions.submit).not.toHaveBeenCalled()
})

it('hides generation for an uploaded asset', async () => {
  await act(async () => root.render(createElement(CollaborationRunControls, { view, node: { ...node, data: { type: 'upload' } } })))
  expect(container.querySelector('button')).toBeNull()
})

it('does not submit when execution permission is lost during pricing', async () => {
  actions.quote.mockImplementation(async () => {
    state = { ...state, canExecute: false }
    notify()
    return quote
  })
  await act(async () => button('生成').click())
  expect(actions.submit).not.toHaveBeenCalled()
})
