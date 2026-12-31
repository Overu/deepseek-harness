// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
  nodes: [{ id: 'tool', type: 'textRedrawTool', selected: true, position: { x: 0, y: 0 }, data: { title: '重绘', params: {}, taskInfo: { status: 'running' } } }],
  state: { status: 'ready', connected: true, locked: true, canEdit: true, canExecute: true, selectedId: 'tool', occupancy: new Map<string, { userId: string; owned: boolean }>(), pendingTools: new Set(['tool']) },
  refresh: vi.fn(async () => {}),
}))
vi.mock('@xyflow/react', () => ({ NodeToolbar: ({ children, isVisible }: { children: ReactNode; isVisible: boolean }) => isVisible ? createElement('div', { 'data-top-toolbar': true }, children) : null,
  Position: { Top: 'top', Bottom: 'bottom' }, Handle: () => null }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => ({ collaboration: {
  getState: () => f.state, subscribe: () => () => {}, graph: {}, editors: { refreshTasks: f.refresh },
} }) }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (selector: (state: { nodes: typeof f.nodes }) => unknown) => selector({ nodes: f.nodes }) }))
vi.mock('@/components/canvasFlow/hooks', () => ({ default: { useNodeOperations: () => ({}) } }))
vi.mock('@/components/canvasFlow/customHandler/LimitHandler', () => ({ default: () => null }))
vi.mock('@/components/canvasFlow/components/nodeControl/NodeTitle', () => ({ default: () => null }))
vi.mock('@/components/canvasFlow/components/nodeControl/NodeOperation', () => ({ default: ({ showPreview }: { showPreview?: boolean }) => createElement('button', null, showPreview ? '预览 删除' : '删除') }))
vi.mock('@/components/canvasFlow/components/CanvasAssetPreview', () => ({ default: () => createElement('div', { role: 'dialog' }, '预览') }))
vi.mock('@/store/nodeOperations', () => ({ nodeOperationsFor: () => ({}) }))
vi.mock('@/components/canvasFlow/customNode/tool/storyboard/CollaborativeStoryboardTool', () => ({ CollaborativeStoryboardTool: () => null }))
vi.mock('../src/collaboration/NativeMediaTools', () => ({ NativeMediaTools: () => null, isNativeMediaTool: () => false }))
vi.mock('../src/collaboration/imageLayer', () => ({ CollaborativeImageLayer: () => null }))
vi.mock('../src/collaboration/videoClip', () => ({ CollaborativeVideoClip: () => null }))
vi.mock('../src/collaboration/NativeImageTools', () => ({ NativeImageTools: () => null }))
vi.mock('../src/collaboration/NativePictureEditors', () => ({ NativePictureEditors: () => null }))
vi.mock('../src/collaboration/NativePoseAndRedraw', () => ({ NativePoseAndRedraw: () => null }))
import { AdvancedToolNode } from '../src/collaboration/AdvancedToolNode'

it('keeps task recovery inside the node and hides the single-node toolbar on multi-selection', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div'); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(AdvancedToolNode, f.nodes[0])))
    const toolbar = container.querySelector('[data-top-toolbar]')!
    expect(toolbar.textContent).toBe('删除')
    expect(container.textContent).toContain('查询原任务')
    await act(async () => root.render(createElement(AdvancedToolNode, {
      ...f.nodes[0], type: 'imageLayoutTool', data: { ...f.nodes[0].data, value: 'https://example.test/image.png' },
    })))
    expect(container.querySelector('[data-top-toolbar]')?.textContent).toBe('删除')
    f.state.occupancy.set('tool', { userId: '2', owned: false })
    await act(async () => root.render(createElement(AdvancedToolNode, { ...f.nodes[0] })))
    expect(container.querySelector('[data-top-toolbar]')).toBeNull()
    f.state.occupancy.clear()
    await act(async () => root.render(createElement(AdvancedToolNode, {
      ...f.nodes[0], type: 'imageLayoutTool', data: { ...f.nodes[0].data, value: 'https://example.test/image.png' },
    })))
    await act(async () => container.firstElementChild!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(container.querySelector('[role=dialog]')?.textContent).toBe('预览')
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '查询原任务')!.click())
    expect(f.refresh).toHaveBeenCalledTimes(1)
    f.nodes.push({ id: 'other', type: 'textRedrawTool', selected: true, position: { x: 0, y: 0 }, data: { title: '', params: {}, taskInfo: { status: '' } } })
    await act(async () => root.render(createElement(AdvancedToolNode, { ...f.nodes[0] })))
    expect(container.querySelector('[data-top-toolbar]')).toBeNull()
  } finally { f.nodes.splice(1); await act(async () => root.unmount()); vi.unstubAllGlobals() }
})
