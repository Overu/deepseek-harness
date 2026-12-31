// @vitest-environment jsdom
import { act, createElement, forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Node } from '@xyflow/react'
import type { CollaborationView } from '../src/collaboration/view'
import type { ToolQuote } from '../src/collaboration/toolRuns'

const fixture = vi.hoisted(() => ({
  nodes: [{ id: 'source', type: 'image', data: { value: 'https://example.test/source.png' } }],
  edges: [{ id: 'edge', source: 'source', target: 'tool', targetHandle: 'image_target' }],
  flushEditor: vi.fn(), flushParameters: vi.fn(), guard: vi.fn(), open: vi.fn(), quote: vi.fn(), submit: vi.fn(), close: vi.fn(),
}))
vi.mock('@xyflow/react', () => ({ Position: { Bottom: 'bottom' }, NodeToolbar: ({ children }: { children: ReactNode }) => createElement('div', null, children) }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (fn: (state: object) => unknown) => fn(fixture) }))
vi.mock('@/components/canvasFlow/components/nodeControl/ToolContent', () => ({ default: () => null }))
vi.mock('@/components/canvasFlow/components/nodeControl/ToolCornerActionButton', () => ({ default: () => null }))
vi.mock('../src/collaboration/imageLayerControls/LayerRegionPicker', () => ({ default: () => null }))
vi.mock('../src/collaboration/imageLayerControls/LayerPromptEditor', () => ({
  default: forwardRef(function Editor(_props, ref) {
    useImperativeHandle(ref, () => ({ flush: fixture.flushEditor }))
    return createElement('div', null, '分层编辑器')
  }),
}))
vi.mock('@/components/canvasFlow/components/promptControl/SendButton', () => ({
  default: ({ allowSend, caculatePoint, onClick }: { allowSend: boolean; caculatePoint: number; onClick(): void }) =>
    createElement('button', { disabled: !allowSend, onClick }, `发送 ${caculatePoint}`),
}))
import toolStyles from '@/components/canvasFlow/customNode/tool/index.module.less'
import { CollaborativeImageLayer } from '../src/collaboration/imageLayer'

const quote: ToolQuote = { canvas_version: '8', discounted_points: 7, original_points: 7, discount_applied: false,
  billing_account_id: '42', pricing_version: 'p', can_submit: true, block_reason: null,
  tool_type: 'IMAGE_LAYERING', node_id: 'tool' }
const layerPrompt = { version: 1, sourceImage: 'https://example.test/source.png', inputSourceImage: 'https://example.test/source.png',
  inputNodeId: 'source', inputEdgeId: 'edge', maxShortSide: 4320,
  sourcePreparation: { status: 'ready', width: 800, height: 800 }, doc: { type: 'doc', content: [{ type: 'paragraph' }] } }
const node: Node = { id: 'tool', type: 'imageLayoutTool', position: { x: 0, y: 0 }, selected: true, data: { params: { layerPrompt } } }
const view = {
  getState: () => ({ canExecute: true }),
  graph: { parameterGuard: () => fixture.guard, flushParameters: fixture.flushParameters },
  editors: { nativeTool: fixture.open },
} as CollaborationView
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks(); vi.useFakeTimers()
  fixture.guard.mockReturnValue(true)
  fixture.flushEditor.mockResolvedValue(true)
  fixture.flushParameters.mockResolvedValue(undefined)
  fixture.quote.mockResolvedValue(quote)
  fixture.submit.mockResolvedValue(undefined)
  fixture.close.mockResolvedValue(undefined)
  fixture.open.mockResolvedValue({ quote: fixture.quote, submit: fixture.submit, close: fixture.close,
    getState: () => ({ active: true, canExecute: true, version: '8' }), reportError: vi.fn() })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  await act(async () => root.render(createElement(CollaborativeImageLayer, {
    node, view, editable: true, change: vi.fn(), onTryConnect: vi.fn(),
  })))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('flushes the selected collaborator document before each quote and direct submission', async () => {
  await act(async () => { await vi.advanceTimersByTimeAsync(250) })
  const button = [...container.querySelectorAll('button')].find(item => item.textContent === '发送 7')!
  expect(button.disabled).toBe(false)
  expect(fixture.flushEditor).toHaveBeenCalledTimes(1)
  expect(fixture.flushParameters).toHaveBeenCalledWith('tool')
  expect(fixture.flushEditor.mock.invocationCallOrder[0]).toBeLessThan(fixture.open.mock.invocationCallOrder[0])
  await act(async () => button.click())
  expect(fixture.flushEditor).toHaveBeenCalledTimes(2)
  expect(fixture.flushParameters).toHaveBeenCalledTimes(2)
  expect(fixture.submit).toHaveBeenCalledExactlyOnceWith(quote)
})

it('does not open a session when the selected collaborator loses the node lock during flush', async () => {
  fixture.flushEditor.mockImplementation(async () => { fixture.guard.mockReturnValue(false); return true })
  await act(async () => { await vi.advanceTimersByTimeAsync(250) })
  expect(fixture.open).not.toHaveBeenCalled()
  expect(fixture.submit).not.toHaveBeenCalled()
})

it('restores the tool background when the layer input is disconnected', async () => {
  expect(container.firstElementChild?.classList.contains(toolStyles.tool)).toBe(false)
  const edges = fixture.edges
  fixture.edges = []
  try {
    await act(async () => root.render(createElement(CollaborativeImageLayer, {
      node, view, editable: true, change: vi.fn(), onTryConnect: vi.fn(),
    })))
    expect(container.firstElementChild?.classList.contains(toolStyles.tool)).toBe(true)
  } finally { fixture.edges = edges }
})
