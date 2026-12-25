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

it('shows the owner charge and member quota and submits only after confirmation', async () => {
  await act(async () => button('生成').click())
  expect(actions.quote).toHaveBeenCalledWith(['n'])
  expect(actions.submit).not.toHaveBeenCalled()
  expect(container.textContent).toContain('画布拥有者')
  expect(container.textContent).toContain('成员剩余额度 30 赛点')
  expect(container.textContent).toContain('5 赛点')
  await act(async () => button('确认使用').click())
  expect(actions.submit).toHaveBeenCalledExactlyOnceWith(['n'], quote)
  expect(container.querySelector('[role=dialog]')).toBeNull()
})

it('does not submit a quote after a remote version change or lost permission', async () => {
  await act(async () => button('生成').click())
  version = '5'
  state = { ...state, canExecute: false }
  await act(async () => notify())
  expect(button('确认使用').disabled).toBe(true)
  expect(container.textContent).toContain('画布有更新')
  await act(async () => button('确认使用').click())
  expect(actions.submit).not.toHaveBeenCalled()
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

it('reports a refused quote without allowing confirmation', async () => {
  actions.quote.mockResolvedValue({ ...quote, can_submit: false, block_reason: 'MEMBER_QUOTA_EXCEEDED' })
  await act(async () => button('生成').click())
  expect(container.textContent).toContain('当前成员额度不足')
  expect(button('确认使用').disabled).toBe(true)
  expect(actions.submit).not.toHaveBeenCalled()
})

it('hides generation for an uploaded asset', async () => {
  await act(async () => root.render(createElement(CollaborationRunControls, { view, node: { ...node, data: { type: 'upload' } } })))
  expect(container.querySelector('button')).toBeNull()
})

it('requires a fresh quote after reconnect even when the canvas version did not change', async () => {
  await act(async () => button('生成').click())
  for (const connected of [false, true]) {
    state = { ...state, connected }
    await act(async () => notify())
  }
  expect(button('确认使用').disabled).toBe(true)
  expect(actions.submit).not.toHaveBeenCalled()
})
