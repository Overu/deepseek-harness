// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { GroupRunControls } from '../src/collaboration/GroupRunControls'
import type { ActiveGroupRun } from '../src/collaboration/groupRuns'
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
import { CollaborationWorkflowRunControls } from '../src/collaboration/RunControls'
const quote: RunQuote = { original_points: 5, discounted_points: 5, discount_applied: false, canvas_version: '8', billing_account_id: '9', pricing_version: 'p', can_submit: true }
const group: Node = { id: 'g', type: 'group', position: { x: 0, y: 0 }, data: {} }
const image: Node = { id: 'i', type: 'image', position: { x: 0, y: 0 }, data: {} }
const state = { connected: true, synchronized: true, canExecute: true, canEdit: true, hasDraft: false, saving: false,
  conflict: false, occupancy: new Map(), runs: [] } as CollaborationViewState
const actions = { quote: vi.fn(), submit: vi.fn(), refresh: vi.fn() }
const view = { subscribe: () => () => {}, getState: () => state, graph: { version: () => '8' }, generation: actions } as CollaborationView
let root: ReturnType<typeof createRoot>, container: HTMLDivElement
const button = (label: string) => [...container.querySelectorAll('button')].find(element => element.textContent?.includes(label))!
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  actions.quote.mockResolvedValue(quote)
  actions.submit.mockResolvedValue(undefined)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })
it('quotes a group without submitting and forwards the approved total only on confirmation', async () => {
  await act(async () => root.render(createElement(CollaborationWorkflowRunControls, { view, nodes: [group] })))
  await act(async () => button('开始执行').click())
  expect(actions.quote).toHaveBeenCalledWith(['g'], { strategy: 'total', groupId: 'g' })
  expect(actions.submit).not.toHaveBeenCalled()
  await act(async () => button('确认使用').click())
  expect(actions.submit).toHaveBeenCalledOnce()
  expect(actions.submit).toHaveBeenCalledWith(['g'], quote)
})
it('requires a new quote after the selection changes', async () => {
  await act(async () => root.render(createElement(CollaborationWorkflowRunControls, { view, nodes: [group] })))
  await act(async () => button('开始执行').click())
  await act(async () => root.render(createElement(CollaborationWorkflowRunControls, { view, nodes: [group, image] })))
  expect(button('确认使用').disabled).toBe(true)
  expect(actions.submit).not.toHaveBeenCalled()
})
it('uses total strategy for a multi-node selection', async () => {
  await act(async () => root.render(createElement(CollaborationWorkflowRunControls, { view, nodes: [group, image] })))
  await act(async () => button('开始执行').click())
  expect(actions.quote).toHaveBeenCalledWith(['g', 'i'], { strategy: 'total' })
})

async function renderGroup(run: ActiveGroupRun | null, node = group) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const groupRuns = { canvasId: '9', read: vi.fn(async () => run), interrupt: vi.fn() }
  client.setQueryData(['canvas-group-run', groupRuns.canvasId, state.actorUserId, node.id], run)
  await act(async () => root.render(createElement(QueryClientProvider, { client },
    createElement(GroupRunControls, { view: { ...view, groupRuns }, node }))))
  return groupRuns
}

it('allows interruption of an active task even when the group hides its start button', async () => {
  const hidden = { ...group, showRunButton: false }
  const groupRuns = await renderGroup({ status: 'RUNNING', canInterrupt: true, taskId: '44' }, hidden)
  expect(button('开始执行')).toBeUndefined()
  await act(async () => button('中断执行').click())
  expect(groupRuns.interrupt).toHaveBeenCalledExactlyOnceWith('g', '44')
  expect(groupRuns.read).toHaveBeenCalledWith('g')
})

it('shows a running task without controls to an observer', async () => {
  await renderGroup({ status: 'RUNNING', canInterrupt: false })
  expect(container.textContent).toContain('执行中')
  expect(container.querySelector('button')).toBeNull()
})

it('prevents another interruption while the server is stopping the group', async () => {
  await renderGroup({ status: 'STOPPING', canInterrupt: true, taskId: '44' })
  expect(container.textContent).toBe('正在中断')
  expect(container.querySelector('button')).toBeNull()
})

it('hides the start button of an idle group when requested by the template', async () => {
  const hidden = { ...group, showRunButton: false }
  await renderGroup(null, hidden)
  expect(container.textContent).toBe('')
})
