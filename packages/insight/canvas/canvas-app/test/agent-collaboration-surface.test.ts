// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { CanvasViewBinding } from '../src/canvas-service-binding'
type FlowProps = { readOnly?: boolean; ownedReadOnly?: boolean; onCollaborationNodeSelection(nodeId: string | null): void }
const fixture = vi.hoisted(() => ({ binding: undefined as CanvasViewBinding | undefined, flowProps: undefined as FlowProps | undefined }))
vi.mock('@tanstack/react-router', () => ({ useParams: () => ({ id: '2873' }) }))
vi.mock('@xyflow/react', () => ({ ReactFlowProvider: ({ children }: { children: ReactNode }) => children }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => fixture.binding }))
vi.mock('../src/canvas-view-navigation', () => ({ CanvasViewNavigation: () => null }))
vi.mock('../legacy/src/hooks/useWorkflowTabGuard', () => ({ useWorkflowTabGuard: () => 'active' }))
vi.mock('../legacy/src/components/canvasFlow', () => ({ default: (props: FlowProps) => {
  fixture.flowProps = props
  return createElement('button', { onClick: () => props.onCollaborationNodeSelection('text-1') }, '文本节点')
} }))
import DesktopCanvas from '../src/desktop-canvas'

it('selects the native text node and releases a late lock without mounting a separate panel', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const graph = { nodes: [{ id: 'text-1', type: 'text', data: { title: '文本', value: '正文' }, position: { x: 1, y: 2 } }] }
  let state = { status: 'ready' as const, occupancy: new Map(), canEdit: true, saving: false, locked: false, selectedId: undefined as string | undefined, draft: undefined as string | undefined }
  const listeners = new Set<() => void>()
  const select = vi.fn(async (id: string) => { state = { ...state, selectedId: id, draft: '正文', locked: true }; listeners.forEach(listener => listener()) })
  const collaboration = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    select, save: vi.fn(), change: vi.fn(), release: vi.fn(), discard: vi.fn(), retry: vi.fn() }
  const readiness = { phase: 'ready', capabilities: { read: true, edit: true } }
  fixture.binding = Object.assign(Object.create(null), { canvasId: '2873', viewId: 'view', collaboration, store: { getState: () => graph, subscribe: () => () => {} },
    getReadiness: () => readiness, subscribeReadiness: () => () => {}, mountEditorRoot: () => () => {}, setFeedback: () => () => {} })
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(DesktopCanvas)))
    expect(fixture.flowProps).toMatchObject({ readOnly: true, ownedReadOnly: true })
    await act(async () => container.querySelector('button')!.click())
    expect(select).toHaveBeenCalledWith('text-1')
    expect(container.querySelector('textarea')).toBeNull()
    await act(async () => fixture.flowProps!.onCollaborationNodeSelection(null))
    expect(collaboration.release).toHaveBeenCalledWith('text-1')
    let resolve!: () => void
    const waiting = new Promise<void>((done) => { resolve = done })
    select.mockImplementationOnce(async () => { await waiting })
    await act(async () => {
      const click = fixture.flowProps!.onCollaborationNodeSelection
      click('text-1')
      click('text-1')
      click(null)
      resolve()
      await waiting
    })
    expect(select).toHaveBeenCalledTimes(2)
    expect(collaboration.release).toHaveBeenCalledTimes(2)
  } finally {
    await act(async () => root.unmount()); container.remove(); fixture.binding = undefined
  }
})
