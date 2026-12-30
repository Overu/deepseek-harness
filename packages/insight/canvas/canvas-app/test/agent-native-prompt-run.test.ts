// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CollaborationView, CollaborationViewState } from '../src/collaboration/view'

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? createElement('div', { role: 'dialog' }, children) : null,
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
}))
import { CollaborationRunControls } from '../src/collaboration/RunControls'

let state: CollaborationViewState
let version: string
let notify: () => void
let root: ReturnType<typeof createRoot>
let container: HTMLDivElement
const actions = { quote: vi.fn(), submit: vi.fn(), refresh: vi.fn() }
const view = {
  subscribe: (listener: () => void) => { notify = listener; return () => {} },
  getState: () => state,
  graph: { version: () => version },
  generation: actions,
} as CollaborationView
const node = { id: 'n', type: 'image', position: { x: 0, y: 0 }, data: { type: 'generate' } }
const renderTrigger = (enabled: boolean, _busy: boolean, quote: () => void) => createElement('button', { disabled: !enabled, onClick: quote }, '试算')

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  state = {
    connected: true,
    synchronized: true,
    canExecute: true,
    canEdit: true,
    hasDraft: false,
    saving: false,
    conflict: false,
    occupancy: new Map(),
    runs: [],
  } as CollaborationViewState
  version = '4'
  actions.quote.mockResolvedValue({ canvas_version: '5', can_submit: true, original_points: 1, discounted_points: 1, billing_account_id: 'a', pricing_version: 'p' })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })

it('waits for the current prompt to save before quoting its new version', async () => {
  let resolve!: () => void
  const save = vi.fn(() => new Promise<void>((done) => { resolve = () => { version = '5'; done() } }))
  await act(async () => root.render(createElement(CollaborationRunControls, { view, node, beforeQuote: save, renderTrigger })))
  await act(async () => container.querySelector('button')!.click())
  expect(save).toHaveBeenCalledOnce()
  expect(actions.quote).not.toHaveBeenCalled()
  await act(async () => resolve())
  expect(actions.quote).toHaveBeenCalledExactlyOnceWith(['n'])
  expect(container.querySelector('[role=dialog]')).toBeNull()
  expect(actions.submit).toHaveBeenCalledExactlyOnceWith(['n'], expect.objectContaining({ canvas_version: '5', can_submit: true }))
})

it('does not quote if saving fails or the execution permission changes', async () => {
  let reject!: (error: Error) => void
  const save = vi.fn(() => new Promise<void>((_done, fail) => { reject = fail }))
  await act(async () => root.render(createElement(CollaborationRunControls, { view, node, beforeQuote: save, renderTrigger })))
  await act(async () => container.querySelector('button')!.click())
  await act(async () => reject(new Error('保存失败')))
  expect(actions.quote).not.toHaveBeenCalled()
  expect(container.querySelector('[role=alert]')).not.toBeNull()
  let resolve!: () => void
  save.mockImplementationOnce(() => new Promise<void>((done) => { resolve = done }))
  await act(async () => container.querySelector('button')!.click())
  state = { ...state, canExecute: false }
  await act(async () => { notify(); resolve() })
  expect(actions.quote).not.toHaveBeenCalled()
})
