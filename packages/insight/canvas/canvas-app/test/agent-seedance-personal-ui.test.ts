// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => {
  const asset = { old: { modelType: 'async_video_draft_create', draft_task_id: 'task', draft_created_at: 1, model: 'model', draft_input_mode: 'text_to_video' }, input: { texts: ['test'] }, expiresAt: 4102444800000 }
  const state = { canvasId: '10', readOnly: false, nodes: [{ id: 'draft', type: 'video', position: { x: 0, y: 0 }, data: { title: '视频', value: 'https://example.test/draft.mp4', params: { model: 'model', modelType: 'text_to_video' } } }],
    edges: [] as object[], modelsMap: { video: [{ value: 'text_to_video', params: [{ value: 'model', taskType: 'async_video_draft_create', params: [{ field: 'resolution', formal_choices: [{ value: '1080p', label: '1080P' }] }] }] }] }, modelNodePermission: null,
    actions: { dragAddNode: vi.fn(), excuteSingle: vi.fn() } }
  return { state, asset }
})
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: f.asset }) }))
vi.mock('@/api/asset', () => ({ getAssetByFileUrl: vi.fn() }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: Object.assign((selector: (state: typeof f.state) => unknown) => selector(f.state), { getState: () => f.state }) }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => binding }))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? createElement('div', { role: 'dialog' }, children) : null,
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
}))
import { PersonalSeedanceFormalControl } from '../src/collaboration/PersonalSeedanceFormalControl'
const binding = {
  guard: {
    run: async (work: () => Promise<void>, idle: () => Promise<void>) => {
      await idle()
      await work()
    },
    assertOperationActive() {},
  },
  store: { getState: () => ({ actions: { awaitMutationsIdle: async () => {} } }) } }
let root: ReturnType<typeof createRoot>, container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_key: string, callback: () => Promise<void>) => callback() } })
  f.state.actions.dragAddNode.mockReset(); f.state.actions.excuteSingle.mockReset(); f.state.nodes.splice(1); f.state.edges.splice(0)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })
it('prepares an explicitly chosen personal formal node without submitting generation', async () => {
  f.state.actions.dragAddNode.mockImplementation(async (node, edge) => { f.state.nodes.push(node); f.state.edges.push(edge) })
  await act(async () => root.render(createElement(PersonalSeedanceFormalControl, { nodeId: 'draft', url: 'https://example.test/draft.mp4' })))
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '生成正片')!.click())
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '1080P')!.click())
  expect(f.state.actions.dragAddNode).toHaveBeenCalledWith(expect.objectContaining({ type: 'video', data: expect.objectContaining({ params: expect.objectContaining({ draft_task_id: 'task', resolution: '1080p', modelType: 'text_to_video' }) }) }), expect.objectContaining({ source: 'draft', sourceHandle: 'video_source', targetHandle: 'video_target' }), expect.objectContaining({ beforeCreate: expect.any(Function) }))
  expect(f.state.actions.excuteSingle).not.toHaveBeenCalled()
  expect(localStorage.getItem('dsh:personal-formal:10:draft')).toBeNull()
})
it('blocks duplicate creation when the previous save is uncertain', async () => {
  f.state.actions.dragAddNode.mockResolvedValue(undefined)
  await act(async () => root.render(createElement(PersonalSeedanceFormalControl, { nodeId: 'draft', url: 'https://example.test/draft.mp4' })))
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '生成正片')!.click())
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '1080P')!.click())
  expect(container.textContent).toContain('保存结果尚未确认')
  expect(localStorage.getItem('dsh:personal-formal:10:draft')).not.toBeNull()
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '1080P')!.click())
  expect(f.state.actions.dragAddNode).toHaveBeenCalledTimes(1)
})
it('stops before creating the node when the source changes during media preparation', async () => {
  f.state.actions.dragAddNode.mockImplementation(async (_node, _edge, options) => {
    f.state.nodes[0] = { ...f.state.nodes[0], data: { ...f.state.nodes[0].data, value: 'https://example.test/new.mp4' } }
    options.beforeCreate()
  })
  await act(async () => root.render(createElement(PersonalSeedanceFormalControl, { nodeId: 'draft', url: 'https://example.test/draft.mp4' })))
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '生成正片')!.click())
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '1080P')!.click())
  expect(container.textContent).toContain('画布或样片已变化')
  expect(f.state.nodes).toHaveLength(1)
  expect(f.state.edges).toHaveLength(0)
})
