// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import EdgeDeleteControl, { SharedEdgeGraph } from '@/components/canvasFlow/customeEdge/EdgeDeleteControl'

const fixture = vi.hoisted(() => ({
  readOnly: true, deletable: true, deleteEdges: vi.fn(), error: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { error: fixture.error } }))
vi.mock('@/store/flowStore', () => ({
  useFlowStore: (select: (state: object) => unknown) => select({ readOnly: fixture.readOnly, actions: fixture }),
}))
vi.mock('@xyflow/react', () => ({
  useStore: (select: (state: object) => unknown) =>
    select({ edgeLookup: new Map([['line', { deletable: fixture.deletable }]]) }),
  useViewport: () => ({ zoom: 0.25 }),
  EdgeLabelRenderer: ({ children }: { children: ReactNode }) => createElement('foreignObject', null, children),
}))

const graph = { apply: vi.fn(), version: () => '42' }
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  vi.clearAllMocks()
  fixture.readOnly = true
  fixture.deletable = true
  container = document.createElement('div')
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function hover(shared: boolean, selected = true) {
  await act(async () => root.render(createElement(SharedEdgeGraph.Provider, { value: shared ? graph : undefined },
    createElement('svg', null, createElement(EdgeDeleteControl, {
      id: 'line', selected, edgePath: 'M 0 0 L 20 20', labelX: 10, labelY: 10, children: createElement('g'),
    })))))
  const path = container.querySelector('path')
  if (path) {
    Object.defineProperty(path, 'getScreenCTM', { value: () => null })
    await act(async () => { path.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  }
  return path
}

it('cuts only the hovered shared edge at the current graph version, once while the command is pending', async () => {
  graph.apply.mockReturnValueOnce(new Promise(() => {}))
  await hover(true, false)
  expect(container.querySelector('button')).toBeNull()
  await act(async () => { vi.advanceTimersByTime(1000) })
  const cut = container.querySelector('button')!
  expect(cut.getAttribute('aria-label')).toBe('剪断连线')
  await act(async () => { cut.click(); cut.click() })
  expect(graph.apply).toHaveBeenCalledExactlyOnceWith({ type: 'delete', ids: [], edgeIds: ['line'] }, '42')
  expect(fixture.deleteEdges).not.toHaveBeenCalled()
})

it('hides the hit area on read-only flows and protected edges', async () => {
  expect(await hover(false)).toBeNull()
  fixture.deletable = false
  expect(await hover(true)).toBeNull()
  fixture.readOnly = false
  expect(await hover(false)).toBeNull()
})

it('reports a rejected command without mutating the local store and allows retry', async () => {
  graph.apply.mockRejectedValueOnce({ message: '连线版本已变化' }).mockResolvedValueOnce([])
  await hover(true)
  await act(async () => container.querySelector('button')!.click())
  expect(fixture.error).toHaveBeenCalledWith('连线版本已变化')
  await act(async () => container.querySelector('button')!.click())
  expect(graph.apply).toHaveBeenCalledTimes(2)
  expect(fixture.deleteEdges).not.toHaveBeenCalled()
})

it('keeps personal canvas deletion local', async () => {
  fixture.readOnly = false
  await hover(false)
  await act(async () => container.querySelector('button')!.click())
  expect(fixture.deleteEdges).toHaveBeenCalledWith(['line'])
  expect(graph.apply).not.toHaveBeenCalled()
})
