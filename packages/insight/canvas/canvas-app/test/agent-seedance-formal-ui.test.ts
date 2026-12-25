// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { CollaborationView } from '../src/collaboration/view'
const fixture = vi.hoisted(() => ({ store: {
  nodes: [{ id: 'draft', data: { value: 'https://example.test/draft.mp4', seedanceDraft: { resultUrl: 'https://example.test/draft.mp4',
    expiresAt: 4102444800000, model: 'model', inputMode: 'text_to_video' } } }],
  modelsMap: { video: [{ value: 'text_to_video', params: [{ value: 'model', params: [{ field: 'resolution', formal_choices: [{ value: '1080p', label: '1080P' }] }] }] }] },
  modelNodePermission: null,
} }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (selector: (value: typeof fixture.store) => unknown) => selector(fixture.store) }))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? createElement('div', { role: 'dialog' }, children) : null,
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
}))
import { SeedanceFormalControl } from '../src/collaboration/SeedanceFormalControl'
let root: ReturnType<typeof createRoot>, container: HTMLDivElement
afterEach(async () => { if (root) await act(async () => root.unmount()); container?.remove(); vi.unstubAllGlobals() })
it('lets the user quote a resolution and explicitly confirm the displayed points', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  const quote = { original_points: 3, discounted_points: 2, discount_applied: true, canvas_version: '8', billing_account_id: '1', pricing_version: null, can_submit: true }
  const select = vi.fn(async () => {}), quoteFormal = vi.fn(async () => quote), submitFormal = vi.fn(async () => {})
  const state = { connected: true, synchronized: true, canEdit: true, canExecute: true }
  const view = { subscribe: () => () => {}, getState: () => state, select, graph: { flushParameters: async () => {} },
    generation: { quoteFormal, submitFormal } } as CollaborationView
  await act(async () => root.render(createElement(SeedanceFormalControl, { nodeId: 'draft', view })))
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '生成正片')!.click())
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '1080P')!.click())
  expect(select).toHaveBeenCalledExactlyOnceWith('draft')
  expect(quoteFormal).toHaveBeenCalledTimes(1)
  expect(submitFormal).not.toHaveBeenCalled()
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '确认使用 2 赛点')!.click())
  expect(submitFormal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sourceId: 'draft', resolution: '1080p' }), quote)
})
