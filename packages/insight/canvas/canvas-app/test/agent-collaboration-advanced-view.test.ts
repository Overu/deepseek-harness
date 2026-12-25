// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { NodeProps } from '@xyflow/react'

const state = { connected: true, locked: false, canEdit: false, occupancy: new Map() }
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => ({ collaboration: { getState: () => state, subscribe: () => () => {} } }) }))
vi.mock('@/components/canvasFlow/hooks', () => ({ default: { useNodeOperations: () => ({}) } }))
vi.mock('@/components/canvasFlow/components/nodeControl/NodeTitle', () => ({ default: ({ name }: { name: string }) => createElement('span', {}, name) }))
vi.mock('@/components/canvasFlow/components/nodeControl/NodeOperation', () => ({ default: () => null }))
vi.mock('../src/collaboration/NativeMediaTools', () => ({ isNativeMediaTool: (type: string) => type === 'videoProcessTool', NativeMediaTools: () => null }))
vi.mock('../src/collaboration/imageLayer', () => ({ CollaborativeImageLayer: () => null }))
vi.mock('../src/collaboration/NativeImageTools', () => ({ NativeImageTools: () => null }))
vi.mock('../src/collaboration/NativePictureEditors', () => ({ NativePictureEditors: () => null }))
vi.mock('../src/collaboration/NativePoseAndRedraw', () => ({ NativePoseAndRedraw: () => null }))
vi.mock('@/components/canvasFlow/customNode/tool/storyboard/StoryboardNodeOperation', () => ({ default: () => null }))
vi.mock('@/components/canvasFlow/customNode/tool/storyboard/CollaborativeStoryboardPrompt', () => ({ CollaborativeStoryboardPrompt: () => null }))
vi.mock('@xyflow/react', () => ({ NodeToolbar: () => null, useReactFlow: () => ({ screenToFlowPosition: (point: unknown) => point }), useNodeConnections: () => [], Handle: ({ id }: { id: string }) => createElement('div', { 'data-handle': id }),
  Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' } }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (select: (state: { nodes: { id:string }[]; edges: never[] }) => unknown) => select({ nodes: [{ id:'p' }, { id:'s' }], edges: [] }) }))
vi.mock('@/components/canvasFlow/customNode/tool/storyboard/StoryboardTable', () => ({
  default: ({ editing }: { editing: boolean }) => createElement('div', { 'data-table-editing': String(editing) }),
}))
import { AdvancedToolNode } from '../src/collaboration/AdvancedToolNode'

it('displays baseline node ports and running state without mounting an external task controller', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(AdvancedToolNode, { id: 'p', type: 'videoProcessTool', data: {
      title: '视频处理1', taskInfo: { status: 'running', taskId: '123' }, value: '',
    } } as NodeProps)))
    expect(host.textContent).toContain('视频处理1')
    expect(host.textContent).toContain('任务进行中')
    expect(host.querySelector('[data-handle="video_target"]')).not.toBeNull()
    expect(host.querySelector('[data-handle="video_source"]')).not.toBeNull()
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() }
})

it('shows storyboard contents using the baseline table with editing disabled', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(AdvancedToolNode, { id: 's', type: 'storyboardTool', data: { title: '分镜' } } as NodeProps)))
    expect(host.textContent).toContain('分镜')
    expect(host.querySelector('[data-table-editing]')?.getAttribute('data-table-editing')).toBe('false')
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() }
})
