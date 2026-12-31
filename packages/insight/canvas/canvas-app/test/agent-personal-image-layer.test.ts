// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CollaborativeImageLayer } from '../src/collaboration/imageLayer'
import { createLayerPromptDoc, getImageLayeringInput } from '../src/collaboration/imageLayerControls/imageLayoutParams'

const fixture = vi.hoisted(() => ({
  start: vi.fn(), resume: vi.fn(), dispose: vi.fn(), error: vi.fn(), save: vi.fn(),
  binding: vi.fn(), props: vi.fn(), controller: vi.fn(),
}))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (select: (state: object) => unknown) => select(fixture.binding().store.getState()) }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: fixture.binding }))
vi.mock('../src/desktop-identity', () => ({ readDesktopIdentity: async () => ({ userId: '42', environment: 'test' }) }))
vi.mock('../src/process-ownership', () => ({ isDesktopProcessOwned: () => false }))
vi.mock('@/components/canvasFlow/utils/modelPermission', () => ({ isToolUsable: () => true }))
vi.mock('@/services/upload/uploadFile', () => ({ uploadFile: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: fixture.error } }))
vi.mock('../src/collaboration/imageLayer', () => ({ CollaborativeImageLayer: (props: object) => { fixture.props(props); return null } }))
vi.mock('../src/collaboration/PersonalImageLayerTaskController', () => ({
  ImageLayeringTaskController: class {
    constructor(scope: object) { fixture.controller(scope) }
    resume = fixture.resume
    dispose = fixture.dispose
    start = fixture.start
  },
}))
import { PersonalImageLayer } from '../src/collaboration/PersonalImageLayer'

const sourceImage = 'https://example.test/input.png'
const snapshot = getImageLayeringInput({ sourceImage, width: 1200, height: 800, shortside: 800 })!
const layerPrompt = { version: 1, sourceImage, inputNodeId: 'in', inputEdgeId: 'edge', doc: createLayerPromptDoc('主体') }
const source = { id: 'in', type: 'image', data: { value: sourceImage } }
const node = { selected: true, id: 'tool', type: 'imageLayoutTool', position: { x: 0, y: 0 }, data: {} }
const props = () => fixture.props.mock.lastCall![0] as ComponentProps<typeof CollaborativeImageLayer>
let host: HTMLElement
let root: ReturnType<typeof createRoot>
beforeEach(async () => {
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  node.data = {}
  source.data.value = sourceImage
  fixture.save.mockResolvedValue(undefined)
  const state = {
    canvasId: '11', nodes: [node, source], edges: [{ id: 'edge', source: 'in', targetHandle: 'image_target', target: 'tool' }],
    actions: { updateNodeData: (_: string, data: object) => { node.data = data }, partialUpdate: fixture.save },
  }
  fixture.binding.mockReturnValue({ canvasId: '11', store: { getState: () => state } })
  host = document.createElement('div')
  root = createRoot(host)
  await act(async () => root.render(createElement(PersonalImageLayer, { node,
    disabled: false, prepareNodes: () => [], onTryConnect: vi.fn() })))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it('resumes on mount, waits for the bound save and ignores a second send while saving', async () => {
  expect(fixture.resume).toHaveBeenCalledTimes(1)
  let finish!: () => void
  fixture.save.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
  await act(async () => { expect(props().change({ layerPrompt })).toBe(true) })
  expect(fixture.save).toHaveBeenCalledWith('11', expect.any(Function), undefined, '42', 'test')
  expect(fixture.save.mock.calls[0][1]()).toMatchObject({ updateNodes: [{ id: 'tool', data: { params: { layerPrompt } } }] })
  const pending = props().personal!.run(snapshot, '主体')
  await props().personal!.run(snapshot, '主体')
  expect(fixture.start).not.toHaveBeenCalled()
  finish()
  await pending
  expect(fixture.start).toHaveBeenCalledExactlyOnceWith({ snapshot, prompt: '主体' })
})

it('does not submit a failed save and allows a retry of the same prompt', async () => {
  fixture.save.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { props().change({ layerPrompt }) })
  await expect(props().personal!.run(snapshot, '主体')).rejects.toThrow('offline')
  expect(fixture.start).not.toHaveBeenCalled()
  expect(host.textContent).toContain('重试保存')
  await act(async () => host.querySelector('button')!.click())
  expect(fixture.save).toHaveBeenCalledTimes(2)
  await props().personal!.run(snapshot, '主体')
  expect(fixture.start).toHaveBeenCalledTimes(1)
})

it('rejects stale prompt data and an input change before submission', async () => {
  await act(async () => { props().change({ layerPrompt }) })
  await expect(props().personal!.run(snapshot, '旧提示词')).rejects.toThrow()
  source.data.value = 'https://example.test/replaced.png'
  expect(() => fixture.save.mock.calls[0][1]()).toThrow()
  await expect(props().personal!.run(snapshot, '主体')).rejects.toThrow()
  expect(fixture.start).not.toHaveBeenCalled()
})

it('retries on the same controller so an unconfirmed initial save retains its run identifier', async () => {
  const { setUi } = fixture.controller.mock.calls[0][0]
  await act(async () => setUi({ busy: false, message: '待核对', canRetry: true }))
  fixture.resume.mockResolvedValueOnce(undefined)
  await act(async () => host.querySelector('button')!.click())
  expect(fixture.controller).toHaveBeenCalledTimes(1)
  expect(fixture.dispose).not.toHaveBeenCalled()
  expect(fixture.resume).toHaveBeenCalledTimes(2)
  expect(fixture.start).not.toHaveBeenCalled()
})
