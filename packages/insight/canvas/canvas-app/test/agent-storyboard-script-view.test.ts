// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Node } from '@xyflow/react'
import type { CollaborationView } from '../src/collaboration/view'

vi.mock('@/store/flowStore', () => ({ useFlowStore: (select: (state: object) => unknown) => select({ nodes: [], edges: [] }) }))
vi.mock('@/components/canvasFlow/utils/util', () => ({ default: { getSourceMap: () => ({ texts: [], images: [], videos: [], mediaInputs: [] }) } }))
vi.mock('@/components/canvasFlow/components/promptControl/ToolModal', () => ({ default: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/canvasFlow/customNode/tool/storyboard/StoryboardPromptModel', () => ({ default: (props: {
  onSelectChange(key: string, value: string): void
  onChangePrompt(value: string): void
  generateControl(enabled: boolean, flush: () => void): ReactNode
}) => createElement('div', null,
  createElement('button', { onClick: () => props.onSelectChange('mode', 'gen_script') }, '剧本模式'),
  createElement('button', { onClick: () => props.onChangePrompt('新提示') }, '提示词'),
  props.generateControl(true, () => {})) }))
vi.mock('../src/collaboration/NativeToolRunControl', () => ({ NativeToolRunControl: ({ disabled, open }: { disabled: boolean; open(): Promise<unknown> }) =>
  createElement('button', { disabled, onClick: () => void open() }, '试算') }))
import { CollaborativeStoryboardPrompt } from '../legacy/src/components/canvasFlow/customNode/tool/storyboard/CollaborativeStoryboardPrompt'

it('routes baseline script inputs and execution through the collaborative graph', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const calls: string[] = []
  const graph = { flushParameters: vi.fn(async () => { calls.push('flush') }) } as CollaborationView['graph']
  const editors = { nativeTool: vi.fn(async () => { calls.push('open') }) } as CollaborationView['editors']
  const view = { graph, editors, getState: () => ({ canExecute: true }) } as CollaborationView
  const change = vi.fn()
  const node: Node = { id: 'board', type: 'storyboardTool', position: { x: 0, y: 0 }, data: { params: { mode: 'custom', prompt: '' } } }
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(CollaborativeStoryboardPrompt, { node, editable: true, change, view })))
    await act(async () => container.querySelectorAll('button')[0].click())
    await act(async () => container.querySelectorAll('button')[1].click())
    await act(async () => container.querySelectorAll('button')[2].click())
    expect(change.mock.calls).toEqual([[{ mode: 'gen_script' }], [{ prompt: '新提示' }]])
    expect(calls).toEqual(['flush', 'open'])
    expect(editors?.nativeTool).toHaveBeenCalledWith('board')
  } finally { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() }
})
