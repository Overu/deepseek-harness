// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CollaborationView } from '../src/collaboration/view'
import type { Node } from '@xyflow/react'

const f = vi.hoisted(() => ({
  state: { selectedId: 'n', connected: true, locked: true }, listeners: new Set<() => void>(),
  nodes: [{ id: 'input', type: 'image', data: { value: 'https://example.test/input.png' } }],
  edges: [{ id: 'edge', source: 'input', target: 'n', targetHandle: 'image_target' }],
  export: vi.fn(), save: vi.fn(), current: vi.fn(), activity: vi.fn(), change: vi.fn(),
  editor: undefined as Record<string, unknown> | undefined, inpaint: undefined as Record<string, unknown> | undefined,
}))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (selector: (value: object) => unknown) => selector({ nodes: f.nodes, edges: f.edges, canvasId: '7' }) }))
vi.mock('@/components/canvasFlow/components/nodeControl/ToolContent', () => ({ default: ({ onTryConnect }: { onTryConnect: () => void }) => createElement('button', { onClick: onTryConnect }, '连接输入') }))
vi.mock('@/components/canvasFlow/components/nodeControl/ToolCornerActionButton', () => ({ default: ({ active, onClick }: { active: boolean; onClick: () => void }) => createElement('button', { disabled: !active, onClick }, '编辑') }))
vi.mock('@/components/canvasFlow/components/CanvasAssetPreview', () => ({ default: () => null }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
const view = {
  getState: () => f.state,
  subscribe: (listener: () => void) => {
    f.listeners.add(listener)
    return () => f.listeners.delete(listener)
  },
  editors: { imageExport: f.export },
} as CollaborationView
const binding = { collaboration: view }
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => binding }))
vi.mock('@/routes/editor', () => ({ default: (props: Record<string, unknown>) => { f.editor = props; return createElement('div', null, '图片编辑器') } }))
vi.mock('@/routes/editor/inpaint', () => ({ default: (props: Record<string, unknown>) => { f.inpaint = props; return createElement('div', null, '局部重绘') } }))
import { NativePictureEditors } from '../src/collaboration/NativePictureEditors'

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const node = (type: string) => ({ id: 'n', type, position: { x: 0, y: 0 }, data: { params: { prompt: '初始', resolution: '2K' } } }) satisfies Node
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  f.current.mockReturnValue(true)
  f.export.mockResolvedValue({ images: ['https://example.test/pinned.png'], isCurrent: f.current, recordActivity: f.activity, save: f.save })
  f.state = { selectedId: 'n', connected: true, locked: true }
  f.nodes[0].data.value = 'https://example.test/input.png'
  f.inpaint = undefined
  f.editor = undefined
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it('loads the image editor with inputs pinned by its editing session', async () => {
  await act(async () => root.render(createElement(NativePictureEditors, { node: node('imageEditorTool'), editable: true, view, change: f.change, onTryConnect: vi.fn() })))
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(f.export).toHaveBeenCalledWith('n')
  expect(f.editor?.imageList).toEqual(['https://example.test/pinned.png'])
})

it('fences an open inpaint editor when its selected lock is lost', async () => {
  await act(async () => root.render(createElement(NativePictureEditors, { node: node('imageInpaintTool'), editable: true, view, change: f.change, onTryConnect: vi.fn() })))
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(f.inpaint?.collaboration).toMatchObject({ editable: true, prompt: '初始', resolution: '2K' })
  f.state.locked = false
  await act(async () => f.listeners.forEach(listener => listener()))
  expect(f.inpaint?.collaboration).toMatchObject({ editable: false })
  const collaboration = f.inpaint!.collaboration as { onChange(patch: object): void }
  collaboration.onChange({ prompt: '过期输入' })
  expect(f.change).not.toHaveBeenCalled()
})

it('keeps the inpaint editor mounted during a pending save on the same grant', async () => {
  const n = node('imageInpaintTool')
  await act(async () =>
    root.render(
      createElement(NativePictureEditors, { node: n, editable: true, view, change: f.change, onTryConnect: vi.fn() }),
    ),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(host.textContent).toContain('局部重绘')
  await act(async () =>
    root.render(
      createElement(NativePictureEditors, { node: n, editable: false, view, change: f.change, onTryConnect: vi.fn() }),
    ),
  )
  expect(host.textContent).toContain('局部重绘')
  expect(f.inpaint?.collaboration).toMatchObject({ editable: false })
})


it('retains the last submitted mask for reopening and lets later edits replace it', async () => {
  const editors = view.editors
  const graph = view.graph
  const scope = { environment: 'test', actorUserId: '1', canvasId: '7', inputKey: 'edge:1' }
  Object.assign(view, { graph: { parameterGuard: () => () => true }, editors: { draftScope: () => scope, nativeTool: vi.fn() } })
  try {
    await act(async () => root.render(createElement(NativePictureEditors, { node: node('imageInpaintTool'), editable: true, view, change: f.change, onTryConnect: vi.fn() })))
    await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
    const first = f.inpaint!.collaboration as {
      draft: { read(): string | undefined; write(value: string): void }
      renderRun(request: () => Promise<never>, disabled: boolean): { props: { onSubmitted(): void } }
    }
    first.draft.write('first mask')
    await act(async () => first.renderRun(async () => { throw new Error('unused') }, false).props.onSubmitted())
    expect(host.textContent).not.toContain('局部重绘')
    await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
    const reopened = f.inpaint!.collaboration as { draft: { read(): string | undefined; write(value: string): void } }
    expect(reopened.draft.read()).toBe('first mask')
    reopened.draft.write('revised mask')
    expect(reopened.draft.read()).toBe('revised mask')
  } finally {
    Object.assign(view, { editors, graph })
    localStorage.clear()
  }
})

it('keeps an inpainting draft editable when its own receipt briefly pauses writes under the same grant', async () => {
  const graph = view.graph
  const guard = vi.fn(() => true)
  Object.assign(view, { graph: { parameterGuard: () => guard } })
  const publish = (status: string) => {
    Object.assign(f.state, { status })
    f.listeners.forEach(listener => listener())
  }
  try {
    await act(async () => root.render(createElement(NativePictureEditors, { node: node('imageInpaintTool'), editable: true, view, change: f.change, onTryConnect: vi.fn() })))
    await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
    guard.mockReturnValue(false)
    await act(async () => publish('connecting'))
    const controls = f.inpaint!.collaboration as { onChange(patch: object): void }
    controls.onChange({ prompt: '暂时不可写' })
    expect(f.change).not.toHaveBeenCalled()
    guard.mockReturnValue(true)
    await act(async () => publish('ready'))
    expect(f.inpaint?.collaboration).toMatchObject({ editable: true })
    controls.onChange({ prompt: '保存后的描述' })
    expect(f.change).toHaveBeenCalledWith({ prompt: '保存后的描述' })
    guard.mockReturnValue(false)
    await act(async () => publish('ready'))
    expect(f.inpaint?.collaboration).toMatchObject({ editable: false })
  } finally { Object.assign(view, { graph }) }
})
