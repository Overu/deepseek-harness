// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import type { Node } from '@xyflow/react'

const fixture = vi.hoisted(() => ({
  binding: undefined as any, identity: vi.fn(), create: vi.fn(), query: vi.fn(), list: vi.fn(), canvas: vi.fn(),
  asset: vi.fn(), addAssets: vi.fn(), writes: [] as any[], ui: [] as any[],
}))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => fixture.binding }))
vi.mock('../src/desktop-identity', () => ({ readDesktopIdentity: fixture.identity }))
vi.mock('../src/collaboration/personalImageLayerApi', () => ({ personalImageLayerApi: () => fixture }))
vi.mock('@/components/canvasFlow/utils/nodeNaming', () => ({
  assignNodeTitles: ({ nodesToAdd }: { nodesToAdd: Node[] }) => nodesToAdd,
  preserveNodeTitle: (node: Node) => node,
}))
vi.mock('@/components/canvasFlow/utils/util', () => ({
  default: { createDragEdge: (_: unknown, target: string) => ({ id: `edge-${target}`, source: 'tool', target }), dealEdge: (edge: object) => edge },
  buildMediaToolOutputNodeData: (data: object, value: string) => ({ ...data, value }),
}))
import { ImageLayeringTaskController } from '../src/collaboration/PersonalImageLayerTaskController'

const input = { modelId: 'decompose-1.0-flash' as const, mode: 'PROMPT_LAYERING' as const,
  sourceImage: 'https://example.test/source.png', shortside: 800, resolution: '1K' as const, numLayers: 8 as const }
const node = (id: string, type = 'image'): Node => ({ id, type, position: { x: 0, y: 0 }, data: { title: id, type: 'tool', params: {}, taskInfo: { status: 'create' } } })
let controller: ImageLayeringTaskController
let state: any
beforeEach(() => {
  vi.clearAllMocks()
  fixture.writes = []; fixture.ui = []
  fixture.identity.mockResolvedValue({ userId: '4', environment: 'test' })
  state = { canvasId: '12', readOnly: false, versionConflict: false, versionNumber: '1',
    nodes: [node('tool', 'imageLayoutTool')], edges: [], actions: {
      setVersionNumber: vi.fn(),
      partialUpdate: vi.fn(async (_canvas: string, build: () => object, _options: unknown, _actor: string,
        _environment: string, confirmed: () => Promise<void>) => { fixture.writes.push(build()); await confirmed() }),
      updateNodeData: vi.fn(),
    } }
  const store = { getState: () => state, setState: (value: object) => { state = { ...state, ...value } } }
  fixture.binding = { canvasId: '12', store, barrier: { consumeUncertain: vi.fn(), isUncertain: () => false }, points: { getState: () => ({ actions: { updateUserPoint: vi.fn() } }) } }
  fixture.canvas.mockImplementation(async () => ({ code: 'SUCCESS', data: { data: JSON.stringify({ nodes: state.nodes, edges: state.edges }), versionNumber: '2' } }))
  fixture.create.mockResolvedValue({ code: 'SUCCESS', data: { taskId: '99', versionNumber: '2' } })
  fixture.list.mockResolvedValue({ code: 'SUCCESS', data: { records: [], total: 0 } })
  fixture.asset.mockResolvedValue({ code: 'SUCCESS', data: null })
  fixture.addAssets.mockResolvedValue({ code: 'SUCCESS' })
  controller = new ImageLayeringTaskController({ canvasId: '12', nodeId: 'tool', actorUserId: '4', environment: 'test',
    prepareNodes: count => Array.from({ length: count }, (_, i) => node(`output-${i}`)),
    canRun: () => true, setUi: value => fixture.ui.push(value),
  })
})
afterEach(() => { controller.dispose(); vi.useRealTimers() })
it('persists the output placeholder and checking state before one submission', async () => {
  await expect(controller.start({ snapshot: input, prompt: '主体' })).resolves.toBe('99')
  expect(fixture.writes).toHaveLength(3)
  expect(fixture.writes[0]).toMatchObject({ addNodes: [{ id: 'output-0' }], updateNodes: [{ data: { params: { layerDelivery: { phase: 'preparing' } } } }] })
  expect(fixture.writes[1]).toMatchObject({ updateNodes: [{ data: { params: { layerDelivery: { phase: 'checking' } } } }] })
  expect(fixture.create).toHaveBeenCalledTimes(1)
  expect(fixture.create.mock.calls[0][0].data).toMatchObject({ modelId: input.modelId, prompt: '主体', childNodeIds: ['output-0'] })
})
it('recovers a lost submission receipt by the original placeholder without resubmitting', async () => {
  fixture.create.mockRejectedValue(new Error('network response lost'))
  fixture.list.mockResolvedValue({ code: 'SUCCESS', data: { records: [{ taskId: '99', nodeId: 'tool', type: 'IMAGE_LAYERING',
    status: 'RUNNING', inputParam: { childNodeIds: ['output-0'] } }], total: 1 } })
  await controller.start({ snapshot: input, prompt: '主体' })
  expect(fixture.create).toHaveBeenCalledTimes(1)
  expect(fixture.list).toHaveBeenCalledTimes(1)
  expect(state.nodes.find((item: Node) => item.id === 'tool').data.params.layerDelivery).toMatchObject({ phase: 'running', taskId: '99' })
})
it('retains an unknown receipt and refuses a second submission when no task matches', async () => {
  fixture.create.mockRejectedValue(new Error('network response lost'))
  await controller.start({ snapshot: input, prompt: '主体' })
  await controller.start({ snapshot: input, prompt: '主体' })
  expect(fixture.create).toHaveBeenCalledTimes(1)
  expect(fixture.ui.at(-1)).toMatchObject({ busy: false, canRetry: true })
})

it('delivers the returned layers and a PSD without a cover exactly once', async () => {
  vi.useFakeTimers()
  fixture.query.mockResolvedValue({ code: 'SUCCESS', data: { taskId: '99', status: 'SUCCESS', result: {
    imageList: ['https://example.test/one.png', 'https://example.test/two.png'],
    psd: { fileUrl: 'https://example.test/result.psd' },
  } } })
  await controller.start({ snapshot: input, prompt: '主体' })
  await vi.advanceTimersByTimeAsync(3000)
  const delivery = state.nodes.find((item: Node) => item.id === 'tool').data.params.layerDelivery
  expect({ phase: delivery.phase, ui: fixture.ui.at(-1) }).toEqual({ phase: 'complete', ui: { busy: false } })
  expect(Object.keys(delivery.outputIds)).toEqual(['0', '1', 'psd'])
  const psd = state.nodes.find((item: Node) => item.id === delivery.outputIds.psd)
  expect(psd.data.value).toBe('https://example.test/result.psd')
  expect(psd.data.params.__psd.previewLayers).toEqual([
    { slot: 0, url: 'https://example.test/one.png' }, { slot: 1, url: 'https://example.test/two.png' },
  ])
  expect(fixture.addAssets).toHaveBeenCalledTimes(2)
  expect(fixture.create).toHaveBeenCalledTimes(1)
})

it('continues a legacy running task using its existing child nodes', async () => {
  vi.useFakeTimers()
  state.nodes = [
    { ...node('tool', 'imageLayoutTool'), data: { title: 'tool', params: {}, taskInfo: { status: 'running', taskId: '77' } } },
    { ...node('legacy'), data: { title: 'legacy', params: {}, taskInfo: { status: 'running', taskId: '77' } } },
  ]
  state.edges = [{ id: 'edge-legacy', source: 'tool', target: 'legacy' }]
  fixture.query.mockResolvedValue({ code: 'SUCCESS', data: { taskId: '77', status: 'SUCCESS',
    result: { childNodeInfo: { legacy: 'https://example.test/legacy.png' } } } })
  await controller.resume()
  await vi.advanceTimersByTimeAsync(3000)
  expect(fixture.create).not.toHaveBeenCalled()
  expect(state.actions.updateNodeData).toHaveBeenCalledWith('legacy', expect.objectContaining({ value: 'https://example.test/legacy.png' }), false, false)
})

it('keeps deleted delivered nodes absent during recovery', async () => {
  vi.useFakeTimers()
  fixture.query.mockResolvedValue({ code: 'SUCCESS', data: { taskId: '99', status: 'SUCCESS', result: {
    imageList: ['https://example.test/one.png', 'https://example.test/two.png'],
    psd: { fileUrl: 'https://example.test/result.psd' },
  } } })
  await controller.start({ snapshot: input, prompt: '' })
  await vi.advanceTimersByTimeAsync(3000)
  const owner = state.nodes.find((item: Node) => item.id === 'tool')
  const removed = owner.data.params.layerDelivery.outputIds['1']
  owner.data.params.layerDelivery.phase = 'partial'
  state.nodes = state.nodes.filter((item: Node) => item.id !== removed)
  state.edges = state.edges.filter((item: { target: string }) => item.target !== removed)
  await controller.resume()
  await vi.advanceTimersByTimeAsync(3000)
  expect(state.nodes.find((item: Node) => item.id === removed)).toBeUndefined()
  expect(fixture.create).toHaveBeenCalledTimes(1)
})

it('keeps an unconfirmed task blocked when multiple matching receipts exist', async () => {
  fixture.create.mockRejectedValue(new Error('network response lost'))
  const task = { nodeId: 'tool', type: 'IMAGE_LAYERING', status: 'RUNNING', inputParam: { childNodeIds: ['output-0'] } }
  fixture.list.mockResolvedValue({ code: 'SUCCESS', data: { records: [{ ...task, taskId: '91' }, { ...task, taskId: '92' }], total: 2 } })
  await controller.start({ snapshot: input, prompt: '' })
  await controller.start({ snapshot: input, prompt: '' })
  expect(fixture.create).toHaveBeenCalledTimes(1)
  expect(state.nodes.find((item: Node) => item.id === 'tool').data.params.layerDelivery.phase).toBe('checking')
  expect(fixture.ui.at(-1)).toMatchObject({ canRetry: true })
})

it('preserves PNG results when asset registration fails and resumes the original task', async () => {
  vi.useFakeTimers()
  fixture.query.mockResolvedValue({ code: 'SUCCESS', data: { taskId: '99', status: 'SUCCESS', result: {
    imageList: ['https://example.test/one.png'], psd: { fileUrl: 'https://example.test/result.psd' },
  } } })
  fixture.addAssets.mockRejectedValueOnce(new Error('asset service unavailable')).mockResolvedValue({ code: 'SUCCESS' })
  await controller.start({ snapshot: input, prompt: '' })
  await vi.advanceTimersByTimeAsync(3000)
  const owner = state.nodes.find((item: Node) => item.id === 'tool')
  expect(owner.data.params.layerDelivery.phase).toBe('partial')
  expect(state.nodes.find((item: Node) => item.id === 'output-0').data.value).toBe('https://example.test/one.png')
  expect(fixture.ui.at(-1)).toMatchObject({ canRetry: true })
  await controller.resume()
  await vi.advanceTimersByTimeAsync(3000)
  expect(state.nodes.find((item: Node) => item.id === 'tool').data.params.layerDelivery.phase).toBe('complete')
  expect(fixture.create).toHaveBeenCalledTimes(1)
})

it('does not publish invalid URLs from a task result', async () => {
  vi.useFakeTimers()
  fixture.query.mockResolvedValue({ code: 'SUCCESS', data: { taskId: '99', status: 'SUCCESS', result: {
    imageList: ['javascript:alert(1)'],
  } } })
  await controller.start({ snapshot: input, prompt: '' })
  await vi.advanceTimersByTimeAsync(3000)
  expect(fixture.ui.at(-1)).toMatchObject({ canRetry: true, message: expect.stringContaining('无效图层地址') })
  expect(fixture.addAssets).not.toHaveBeenCalled()
  expect(state.nodes.find((item: Node) => item.id === 'output-0').data.value).toBeUndefined()
})

it('allows a new submission only when the request was definitely not sent', async () => {
  fixture.create.mockRejectedValueOnce(Object.assign(new Error('cancelled before send'), { requestPhase: 'not_sent' }))
  await controller.start({ snapshot: input, prompt: '' })
  expect(state.nodes.find((item: Node) => item.id === 'tool').data.params.layerDelivery.phase).toBe('failed')
  expect(fixture.list).not.toHaveBeenCalled()
  await controller.start({ snapshot: input, prompt: '' })
  expect(fixture.create).toHaveBeenCalledTimes(2)
})

it('publishes the placeholder only after its queued write is confirmed', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  state.actions.partialUpdate.mockImplementationOnce(async (_canvas: string, build: () => object, _options: unknown, _actor: string,
    _environment: string, confirmed: () => Promise<void>) => {
    fixture.writes.push(build())
    await gate
    await confirmed()
  })
  const pending = controller.start({ snapshot: input, prompt: '' })
  expect(state.nodes.map((item: Node) => item.id)).toEqual(['tool'])
  expect(state.edges).toEqual([])
  expect(fixture.create).not.toHaveBeenCalled()
  release()
  await pending
  expect(state.nodes.some((item: Node) => item.id === 'output-0')).toBe(true)
  expect(fixture.create).toHaveBeenCalledTimes(1)
})

it('does not submit when initial placeholder persistence is unknown', async () => {
  state.actions.partialUpdate.mockRejectedValueOnce(Object.assign(new Error('save unknown'), { requestPhase: 'sent_unknown' }))
  await controller.start({ snapshot: input, prompt: '' })
  expect(fixture.create).not.toHaveBeenCalled()
  expect(fixture.ui.at(-1)).toMatchObject({ canRetry: true })
  await controller.start({ snapshot: input, prompt: '' })
  expect(fixture.create).not.toHaveBeenCalled()
})


it('cleans a confirmed preparing placeholder after its save receipt was lost before submission', async () => {
  state.actions.partialUpdate.mockImplementationOnce(async (_canvas: string, build: () => any) => {
    const payload = build()
    const tool = { ...state.nodes[0], data: { ...state.nodes[0].data, ...payload.updateNodes[0].data } }
    fixture.canvas.mockResolvedValueOnce({ code: 'SUCCESS', data: { data: JSON.stringify({ nodes: [tool, ...payload.addNodes], edges: payload.allEdges }), versionNumber: '2' } })
    throw Object.assign(new Error('save response lost'), { requestPhase: 'sent_unknown' })
  })
  await controller.start({ snapshot: input, prompt: '' })
  expect(fixture.create).not.toHaveBeenCalled()
  expect(state.nodes.find((item: Node) => item.id === 'tool').data.params.layerDelivery.phase).toBe('failed')
  expect(state.nodes.find((item: Node) => item.id === 'output-0')).toBeUndefined()
  expect(fixture.ui.at(-1)).toMatchObject({ busy: false, message: '分层准备已恢复，请重新生成' })
})

it('does not publish or submit after the account changes during placeholder persistence', async () => {
  fixture.identity.mockResolvedValueOnce({ userId: '5', environment: 'test' })
  await controller.start({ snapshot: input, prompt: '' })
  expect(fixture.create).not.toHaveBeenCalled()
  expect(state.nodes.find((item: Node) => item.id === 'output-0')).toBeUndefined()
})
