// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Node } from '@xyflow/react'

const fixture = vi.hoisted(() => ({
  nodes: [{ id: 'input', type: 'image', data: { value: 'https://example.test/source.png' } }],
  edges: [{ source: 'input', target: 'n', targetHandle: 'image_target' }],
  changes: vi.fn(), connect: vi.fn(), extension: vi.fn(),
}))
vi.mock('@xyflow/react', () => ({ Position: { Bottom: 'bottom' }, NodeToolbar: ({ children, isVisible }: { children: ReactNode; isVisible: boolean }) => isVisible ? children : null }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (fn: (state: object) => unknown) => fn({ ...fixture, canvasId: '1' }) }))
vi.mock('@/components/canvasFlow/components/nodeControl/ToolContent', () => ({ default: ({ onClick, onTryConnect }: { onClick(): void; onTryConnect(): void }) => createElement('div', null,
  createElement('button', { onClick }, 'edit'), createElement('button', { onClick: onTryConnect }, 'connect')) }))
vi.mock('@/components/canvasFlow/components/CanvasAssetPreview', () => ({ default: ({ nodeId }: { nodeId: string }) => createElement('div', { 'data-preview': nodeId }) }))
vi.mock('@/components/canvasFlow/components/toolControl/HighDefinition', () => ({ default: ({ onParamsChange, hideSend, renderSend }: { onParamsChange(v: object): void; hideSend: boolean; renderSend?(allowed: boolean): ReactNode }) => createElement('div', null,
  createElement('button', { onClick: () => onParamsChange({ resolution: '4K' }), 'data-hide': hideSend }, 'image resolution'), renderSend?.(true)) }))
vi.mock('@/components/canvasFlow/components/promptControl/SendButton', () => ({ default: ({ allowSend, onClick }: { allowSend: boolean; onClick(): void }) => createElement('button', { disabled: !allowSend, onClick }, '原生试算') }))
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? createElement('div', { role: 'dialog' }, children) : null,
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
}))
vi.mock('@/components/canvasFlow/components/toolControl/HighDefinitionVideo', () => ({ default: ({ onParamsChange }: { onParamsChange(v: object): void }) => createElement('button', { onClick: () => onParamsChange({ resolution: '1080p' }) }, 'video resolution') }))
vi.mock('@/components/canvasFlow/components/toolControl/MultiView', () => ({ default: ({ onInteractiveChange }: { onInteractiveChange(v: object): void }) => createElement('button', { onClick: () => onInteractiveChange({ horizontal: 45, vertical: 10, zoom: 5 }) }, 'view') }))
vi.mock('@/components/canvasFlow/customNode/tool/panorama/PanoramaPromptModel', () => ({ default: ({ onChangePrompt, onSelectChange }: { onChangePrompt(v: string): void; onSelectChange(k: string, v: string): void }) => createElement('div', null,
  createElement('button', { onClick: () => onChangePrompt('风景') }, 'prompt'), createElement('button', { onClick: () => onSelectChange('taskId', 'ignored') }, 'invalid')) }))
vi.mock('@/components/canvasFlow/customNode/tool/panorama/PanoramaViewer', () => ({ default: ({ mode, onClose, onFullscreen }: {
  mode: string
  onClose(): void
  onFullscreen(): void
}) => createElement('div', { 'data-mode': mode }, createElement('button', { onClick: onFullscreen }, 'fullscreen'),
  createElement('button', { onClick: onClose }, 'close')) }))
vi.mock('@/routes/editor/extension', () => ({ default: ({ onSaveConfiguration, collaboration }: { onSaveConfiguration(v: object): void; collaboration?: object }) => {
  fixture.extension(collaboration)
  return createElement('button', { onClick: () => onSaveConfiguration({ resolution: '1K', aspectRatio: '1:1', canvasSize: { width: 100, height: 100 }, imageLayout: [] }) }, 'save crop')
} }))
import { NativeImageTools } from '../src/collaboration/NativeImageTools'

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const node = (type: string): Node => ({ id: 'n', type, selected: true, position: { x: 0, y: 0 }, data: { params: {}, taskInfo: { status: '' } } })
const render = (type: string, editable = true) =>
  root.render(
    createElement(NativeImageTools, {
      node: node(type),
      editable,
      change: fixture.changes,
      onTryConnect: fixture.connect,
    }),
  )
const click = (label: string) => [...host.querySelectorAll('button')].find(button => button.textContent === label)!.click()
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks(); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it.each([
  ['highDefinitionTool', 'image resolution', { resolution: '4K' }],
  ['highDefinitionVideoTool', 'video resolution', { resolution: '1080p' }],
  ['multiViewTool', 'view', { horizontalAngle: 45, verticalAngle: 10, zoom: 5 }],
  ['panoramaTool', 'prompt', { prompt: '风景' }],
] as const)('sends native %s input through the shared operation', async (type, label, expected) => {
  await act(async () => render(type))
  await act(async () => click(label))
  expect(fixture.changes).toHaveBeenCalledWith(expected)
  if (type === 'panoramaTool') {
    await act(async () => click('invalid'))
    expect(fixture.changes).toHaveBeenCalledTimes(1)
  }
  await act(async () => render(type, false))
  await act(async () => click(label))
  expect(fixture.changes).toHaveBeenCalledTimes(1)
})

it('saves extension geometry without passing the input URL into parameters', async () => {
  await act(async () => render('sizeAdaptTool'))
  await act(async () => click('edit'))
  await act(async () => click('save crop'))
  expect(fixture.changes).toHaveBeenCalledWith({ imageParam: { resolution: '1K', aspectRatio: '1:1', canvasSize: { width: 100, height: 100 }, imageLayout: [] } })
})

it('previews a connected input using the source node identity', async () => {
  await act(async () => render('highDefinitionTool'))
  await act(async () => host.querySelector('img')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(host.querySelector('[data-preview="input"]')).not.toBeNull()
})

it('does not expose controls requiring an image before one is connected', async () => {
  const edges = fixture.edges.splice(0)
  try {
    await act(async () => render('highDefinitionTool'))
    expect(host.textContent).not.toContain('image resolution')
    await act(async () => click('connect'))
    expect(fixture.connect).toHaveBeenCalledOnce()
    await act(async () => render('highDefinitionTool', false))
    await act(async () => click('connect'))
    expect(fixture.connect).toHaveBeenCalledOnce()
  } finally { fixture.edges.push(...edges) }
})

it('closes the old extension layout when a collaborator replaces its source', async () => {
  const source = fixture.nodes[0].data
  const saved = source.value
  try {
    await act(async () => render('sizeAdaptTool'))
    await act(async () => click('edit'))
    expect(host.textContent).toContain('save crop')
    source.value = 'https://example.test/other.png'
    await act(async () => render('sizeAdaptTool'))
    expect(host.textContent).not.toContain('save crop')
    expect(fixture.changes).not.toHaveBeenCalled()
  } finally { source.value = saved }
})

it('keeps the shared extension mounted while its own commit is pending', async () => {
  let status = 'ready'
  const guard = vi.fn(() => true)
  const view = {
    getState: () => ({ connected: true, locked: true, selectedId: 'n', status }),
    graph: { parameterGuard: () => guard },
    editors: { draftScope: () => ({ environment: 'test', actorUserId: '1', canvasId: '1', inputKey: 'e1' }) },
  }
  const shared = (editable: boolean) => createElement(NativeImageTools, { node: node('sizeAdaptTool'), editable, change: fixture.changes, onTryConnect: fixture.connect, view: view as import('../src/collaboration/view').CollaborationView })
  await act(async () => root.render(shared(true)))
  await act(async () => click('edit'))
  expect(host.textContent).toContain('save crop')
  guard.mockReturnValue(false)
  status = 'connecting'
  await act(async () => root.render(shared(false)))
  expect(host.textContent).toContain('save crop')
  status = 'ready'
  guard.mockReturnValue(true)
  await act(async () => root.render(shared(true)))
  expect(host.textContent).toContain('save crop')
  guard.mockReturnValue(false)
  await act(async () => root.render(shared(true)))
  expect(host.textContent).not.toContain('save crop')
})


it('retains the last submitted extension draft and replaces it after further edits', async () => {
  const view = {
    getState: () => ({ connected: true, locked: true, selectedId: 'n' }),
    graph: { parameterGuard: () => () => true },
    editors: { draftScope: () => ({ environment: 'test', actorUserId: '1', canvasId: '1', inputKey: 'e1' }), nativeTool: vi.fn() },
  }
  const shared = () => createElement(NativeImageTools, { node: node('sizeAdaptTool'), editable: true, change: fixture.changes, onTryConnect: fixture.connect, view: view as import('../src/collaboration/view').CollaborationView })
  try {
    await act(async () => root.render(shared()))
    await act(async () => click('edit'))
    const first = fixture.extension.mock.lastCall![0] as {
      draft: { read(): string | undefined; write(value: string): void }
      renderRun(request: () => never, disabled: boolean): { props: { onSubmitted(): void } }
    }
    first.draft.write('first geometry')
    await act(async () => first.renderRun(() => { throw new Error('unused') }, false).props.onSubmitted())
    expect(host.textContent).not.toContain('save crop')
    await act(async () => click('edit'))
    const reopened = fixture.extension.mock.lastCall![0] as { draft: { read(): string | undefined; write(value: string): void } }
    expect(reopened.draft.read()).toBe('first geometry')
    reopened.draft.write('revised geometry')
    expect(reopened.draft.read()).toBe('revised geometry')
  } finally { localStorage.clear() }
})

it('moves a panorama between embedded and fullscreen views without an edit lease or graph write', async () => {
  const panorama = node('panoramaTool')
  panorama.data.value = 'https://example.test/panorama.jpg'
  await act(async () =>
    root.render(
      createElement(NativeImageTools, {
        node: panorama,
        editable: false,
        change: fixture.changes,
        onTryConnect: fixture.connect,
      }),
    ),
  )
  for (const [button, mode] of [['进入全景', 'embedded'], ['fullscreen', 'fullscreen'], ['close', 'embedded'], ['close', undefined]] as const) {
    await act(async () => click(button))
    expect(host.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe(mode)
  }
  expect(fixture.changes).not.toHaveBeenCalled()
})

it('uses the native image prompt send control and waits for the parameter commit before quoting', async () => {
  const flush = vi.fn(async () => {})
  const quote = vi.fn(async () => ({ canvas_version: '2', discounted_points: 7, original_points: 7, can_submit: true, remaining_quota_points: 0 }))
  const close = vi.fn(async () => {})
  const state = { active: true, canExecute: true, version: '2' }
  const start = vi.fn(async () => ({
    getState: () => state, subscribe: () => () => {},
    quote, close, reportError: vi.fn(), submit: vi.fn(),
  }))
  const view = { getState: () => ({ connected: true, locked: true, selectedId: 'n', status: 'ready', canExecute: true }),
    graph: { flushParameters: flush }, editors: { nativeTool: start } } as import('../src/collaboration/view').CollaborationView
  await act(async () => root.render(createElement(NativeImageTools, { node: node('highDefinitionTool'), editable: true,
    change: fixture.changes, onTryConnect: fixture.connect, view })))
  await act(async () => click('原生试算'))
  expect(flush).toHaveBeenCalledWith('n')
  expect(flush.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0])
  expect(start).toHaveBeenCalledWith('n')
  expect(quote).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain('确认生成')
  await act(async () => click('取消'))
  expect(close).toHaveBeenCalledTimes(1)
})
