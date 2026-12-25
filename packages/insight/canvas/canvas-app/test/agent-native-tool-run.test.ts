import { expect, it, vi } from 'vitest'
import { uploadFile } from '@/services/upload/uploadFile'
import { prepareLayer } from '../src/collaboration/pictureRun'
import { createNativeToolRuns } from '../src/collaboration/nativeToolRun'
import { CanvasToolRuns, type ToolInput } from '../src/collaboration/toolRuns'
import type { CanvasSnapshot, EditOperation, JsonObject } from '../src/collaboration/protocol'
import type { ToolLease } from '../src/collaboration/specialty'
import type { ModelCatalog } from '../src/collaboration/nativeMedia'

vi.mock('@/components/canvasFlow/components/toolControl/AudioClip', () => ({ getAudioDuration: async () => 5 }))
vi.mock('@/utils/mediaDuration', () => ({ getVideoDurationFromUrl: async () => 6 }))

function storage(): Storage {
  const values = new Map<string, string>()
  return { get length() { return values.size }, clear: () => values.clear(), getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key)
    },
    setItem: (key, value) => {
      values.set(key, value)
    } }
}

function setup() {
  let snapshot: CanvasSnapshot = { canvasId: '9', actorUserId: '42', ownerUserId: '42', isOwner: true, name: '',
    collaborationMode: 'COLLAB', collaborationVersion: '8', writeProtocol: 'COLLAB',
    permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: { nodes: [
      { id: 'video', type: 'video', position: { x: 0, y: 0 }, data: { value: 'https://example.invalid/input.mp4' } },
      { id: 'tool', type: 'highDefinitionVideoTool', position: { x: 500, y: 0 }, data: { params: {
        modelId: 'seedance-2.5', algorithmTaskType: 'async_video_editing_create', prompt: '', resolution: '720p', duration: -1,
      } } },
    ], edges: [{ id: 'input', source: 'video', target: 'tool', sourceHandle: 'video_source', targetHandle: 'video_target' }] },
    nodeRevisions: { video: '1', tool: '2' }, edgeRevisions: { input: '1' },
  }
  const state = { nextPrice: 7, active: true, outcome: 'accepted' as 'accepted' | 'lost', resolution: 'offline' as 'offline' | 'committed',
    requests: [] as Array<{ path: string; body?: object; method?: string }>, accepted: undefined as object | undefined }
  const saved = storage()
  const call = vi.fn(async (path: string, body?: object, method?: 'GET' | 'POST'): Promise<unknown> => {
    state.requests.push({ path, body, method })
    if (path.includes('&quote=true')) {
      const input = body as ToolInput
      return {
        original_points: state.nextPrice,
        discounted_points: state.nextPrice,
        discount_applied: false,
        canvas_version: input.expectedCanvasVersion,
        billing_account_id: '42', pricing_version: 'p', tool_type: input.type, node_id: input.nodeId, can_submit: true, block_reason: null }
    }
    if (path.includes('/commands/') && path.endsWith('/cancel')) {
      if (state.resolution === 'offline') throw new Error('connection lost')
      const commandId = path.split('/commands/')[1].split('/')[0]
      return { commandId, status: 'COMMITTED', result: state.accepted }
    }
    if (path.includes('/result?')) return { taskId: '77', externalTaskId: 'ext', actorUserId: '42', canvasId: '9', status: 'SUCCEEDED',
      dispatchStatus: 'DISPATCHED', accountId: '42', pricingVersion: 'p', failureCode: null, billingStatus: 'SETTLED',
      deductDetailId: '1', result: { videoUrls: ['https://example.invalid/result.mp4'] } }
    if (path.includes('/external-task?')) {
      const command = body as { commandId: string }
      state.accepted = { commandId: command.commandId, taskId: '77', externalTaskId: 'ext', actorUserId: '42', status: 'ACCEPTED',
        accountId: '42', pricingVersion: 'p' }
      if (state.outcome === 'lost') throw new Error('connection lost')
      return state.accepted
    }
    throw new Error('unexpected endpoint')
  })
  const manager = new CanvasToolRuns('9', '42', 'test', saved, call)
  const recover = vi.fn(async () => {})
  const balance = vi.fn()
  const notify = vi.fn()
  const commit = vi.fn(async (operations: EditOperation[]) => {
    const next = structuredClone(snapshot)
    for (const operation of operations) {
      if (operation.type === 'createNode') {
        next.graph.nodes.push({ id: operation.nodeId, type: operation.nodeType, position: operation.position, data: operation.data })
        next.nodeRevisions[operation.nodeId] = '0'
      } else if (operation.type === 'createEdge') {
        const edges = operation.virtual ? (next.graph.virtualEdges ??= []) : next.graph.edges
        edges.push({ id: operation.edgeId, source: operation.sourceNodeId, target: operation.targetNodeId,
          sourceHandle: operation.sourceHandle, targetHandle: operation.targetHandle })
        next.edgeRevisions[operation.edgeId] = '0'
      } else if (operation.type === 'deleteNode') {
        next.graph.nodes = next.graph.nodes.filter(node => node.id !== operation.nodeId)
        next.graph.edges = next.graph.edges.filter(edge => edge.source !== operation.nodeId && edge.target !== operation.nodeId)
        delete next.nodeRevisions[operation.nodeId]
      } else if (operation.type === 'patchNode') {
        const node = next.graph.nodes.find(item => item.id === operation.nodeId)!
        const patch = operation.patch?.data as JsonObject
        node.data = { ...node.data, ...patch }
        next.nodeRevisions[operation.nodeId] = String(Number(next.nodeRevisions[operation.nodeId]) + 1)
      }
    }
    next.collaborationVersion = String(Number(next.collaborationVersion) + 1)
    snapshot = next
  })
  const lease: ToolLease = { environment: 'test', recordActivity: vi.fn(), id: 'tool', session: { sessionId: 'session', sessionEpoch: '1', connectionId: 'connection' },
    snapshot: () => snapshot, catalog: () => ({ modelsMap: {}, modelNodePermission: null } as ModelCatalog),
    assertExport: vi.fn(), assertActive() { if (!state.active) throw new Error('lease lost') }, subscribe: () => () => {}, commit,
    execute: async (_ids, check, action) => { check(); return action(check) },
    project: { read: vi.fn(), write: vi.fn() }, reportError: vi.fn(),
  }
  const resident = { connected: () => true, recover, balance, notify }
  const service = createNativeToolRuns(manager, resident)
  return { service, manager, resident, lease, state, snapshot: () => snapshot, saved, call, commit }
}

it('rechecks price with bound output and submits exactly the confirmed tool', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  expect(f.commit).not.toHaveBeenCalled()
  expect(f.manager.records()).toEqual([])
  await session.submit(quote)
  const [record] = f.manager.records()
  expect(record.accepted).toMatchObject({ taskId: '77', actorUserId: '42' })
  expect(record.intent.payload).toMatchObject({ expectedCanvasVersion: '9', nodeId: 'tool', type: 'VIDEO_UPSCALE', maxPoints: 7 })
  const output = record.intent.payload.data.childNodeIds
  expect(output).toEqual([expect.any(String)])
  expect(f.snapshot().graph.nodes.find(node => node.id === output![0])).toMatchObject({ type: 'video', data: { type: 'tool', value: '' } })
  expect(f.snapshot().graph.edges.some(edge => edge.source === 'tool' && edge.target === output![0])).toBe(true)
  expect(f.resident.recover).toHaveBeenCalled()
})

it('does not submit after the final price increases and removes the untouched output', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  f.state.nextPrice = 8
  await expect(session.submit(quote)).rejects.toMatchObject({ code: 'PRICE_CHANGED' })
  expect(f.manager.records()).toEqual([])
  expect(f.snapshot().graph.nodes.map(node => node.id)).toEqual(['video', 'tool'])
  expect(f.state.requests.filter(request => request.path.includes('/external-task?') && !request.path.includes('quote=true'))).toHaveLength(0)
})

it('preserves the original record and output when the submission receipt is lost', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  f.state.outcome = 'lost'
  await expect(session.submit(quote)).rejects.toThrow('connection lost')
  expect(f.manager.records()).toHaveLength(1)
  expect(f.manager.records()[0]).toMatchObject({ attempted: true, accepted: null })
  expect(f.snapshot().graph.nodes).toHaveLength(3)
  await expect(session.quote()).rejects.toBeDefined()
})

it('recovers a committed lost receipt and its terminal task without resubmitting', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  f.state.outcome = 'lost'
  await expect(session.submit(quote)).rejects.toThrow('connection lost')
  f.state.resolution = 'committed'
  const restored = createNativeToolRuns(new CanvasToolRuns('9', '42', 'test', f.saved, f.call), f.resident)
  await restored.refresh()
  expect(f.manager.records()[0].accepted).toMatchObject({ taskId: '77' })
  await restored.refresh()
  expect(f.manager.records()[0].task).toMatchObject({ status: 'SUCCEEDED', billingStatus: 'SETTLED' })
  expect(f.state.requests.filter(request => request.path.includes('/external-task?') && !request.path.includes('quote=true'))).toHaveLength(1)
  expect(f.resident.recover).toHaveBeenCalled()
})

it('rejects confirmation after the node lease is lost before creating an output', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  expect(session.getState().active).toBe(true)
  f.state.active = false
  expect(session.getState()).toMatchObject({ active: false, canExecute: false })
  await expect(session.submit(quote)).rejects.toThrow('lease lost')
  expect(f.commit).not.toHaveBeenCalled()
  expect(f.manager.records()).toEqual([])
})

it('rejects confirmation after the canvas version changes', async () => {
  const f = setup()
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  f.snapshot().collaborationVersion = '9'
  await expect(session.submit(quote)).rejects.toBeDefined()
  expect(f.commit).not.toHaveBeenCalled()
  expect(f.manager.records()).toEqual([])
})


it('quotes only the confirmed real input for image and multi-view tasks', async () => {
  for (const [kind, taskType] of [['highDefinitionTool', 'IMAGE_UPSCALE'], ['multiViewTool', 'MULTI_ANGLES']] as const) {
    const f = setup()
    const graph = f.snapshot().graph
    graph.nodes[0].type = 'image'
    graph.nodes[0].data.value = 'https://example.invalid/input.png'
    graph.nodes[1].type = kind
    graph.nodes[1].data.params = kind === 'highDefinitionTool' ? { resolution: '4K' } : { zoom: 5, horizontalAngle: 90, verticalAngle: 0 }
    graph.edges[0].sourceHandle = 'image_source'
    graph.edges[0].targetHandle = 'image_target'
    graph.virtualNodes = [{ ...graph.nodes[0], id: 'virtual', data: { value: 'https://example.invalid/ignored.png' } }]
    graph.virtualEdges = [{ ...graph.edges[0], id: 'virtual-edge', source: 'virtual' }]
    const session = f.service.open(f.lease)
    await session.quote()
    expect(f.state.requests[0].body).toMatchObject({ type: taskType, data: { imageUrlList: ['https://example.invalid/input.png'] } })
    expect(JSON.stringify(f.state.requests)).not.toContain('ignored.png')
    expect(f.commit).not.toHaveBeenCalled()
  }
})

it('quotes and submits panorama on the original node without creating output placeholders', async () => {
  const f = setup(), graph = f.snapshot().graph
  graph.nodes[1].type = 'panoramaTool'
  graph.nodes[1].data.params = { modelType: 'text_to_image', resolution: '2K', prompt: '全景场景' }
  graph.edges = []
  const session = f.service.open(f.lease), quote = await session.quote()
  expect(f.state.requests[0].body).toMatchObject({ type: 'PANORAMA', data: { type: 'text_to_image', prompt: '全景场景', imageUrlList: [] } })
  expect(f.commit).not.toHaveBeenCalled()
  await session.submit(quote)
  expect(f.commit).not.toHaveBeenCalled()
  expect(f.manager.records()[0].intent.payload).toMatchObject({ type: 'PANORAMA', expectedCanvasVersion: '8' })
  expect(f.manager.records()[0].intent.payload.data).not.toHaveProperty('childNodeIds')
})

it('rejects incompatible panorama input before quoting', async () => {
  const f = setup(), graph = f.snapshot().graph
  graph.nodes[0].type = 'image'; graph.nodes[1].type = 'panoramaTool'
  graph.nodes[1].data.params = { modelType: 'text_to_image', resolution: '2K', prompt: '全景' }
  graph.edges[0].sourceHandle = 'image_source'; graph.edges[0].targetHandle = 'image_target'
  const session = f.service.open(f.lease)
  await expect(session.quote()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(f.call).not.toHaveBeenCalled()
})

it.each(['custom', 'gen_script', 'video_understand'] as const)('quotes and executes %s storyboard without creating media outputs', async (mode) => {
  const f = setup(), graph = f.snapshot().graph
  graph.nodes[1].type = 'storyboardTool'
  graph.nodes[1].data.params = { model: 'AI_STORYBOARD_GENERATION', mode, prompt: '故事' }
  if (mode !== 'video_understand') graph.edges = []
  const session = f.service.open(f.lease)
  const quote = await session.quote()
  expect(f.state.requests[0].body).toMatchObject({ type: 'AI_STORYBOARD_GENERATION', data: mode === 'video_understand' ?
    { type: mode, videoUrlList: ['https://example.invalid/input.mp4'] } : { type: mode, prompt: '故事' } })
  await session.submit(quote)
  expect(f.commit).not.toHaveBeenCalled()
  expect(f.manager.records()[0].intent.payload.data).not.toHaveProperty('childNodeIds')
  await expect(f.service.open(f.lease).quote()).rejects.toThrow()
})

it('rejects unsupported storyboard input combinations before requesting a quote', async () => {
  const f = setup(), graph = f.snapshot().graph
  graph.nodes[1].type = 'storyboardTool'
  graph.nodes[1].data.params = { model: 'AI_STORYBOARD_GENERATION', mode: 'gen_script', prompt: '故事' }
  await expect(f.service.open(f.lease).quote()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(f.call).not.toHaveBeenCalled()
})

it('uses the baseline angle normalization for a negative multi-view angle', async () => {
  const f = setup(), graph = f.snapshot().graph
  graph.nodes[0].type = 'image'; graph.nodes[1].type = 'multiViewTool'
  graph.nodes[1].data.params = { horizontalAngle: -90, verticalAngle: 30, zoom: 5 }
  graph.edges[0].sourceHandle = 'image_source'; graph.edges[0].targetHandle = 'image_target'
  await f.service.open(f.lease).quote()
  expect(f.state.requests[0].body).toMatchObject({ data: { imageParam: { horizontalAngle: 270, verticalAngle: 30, zoom: 5 } } })
})

it.each(['highDefinitionTool', 'multiViewTool'] as const)('creates a linked image output for %s after confirmation', async (kind) => {
  const f = setup(), graph = f.snapshot().graph
  graph.nodes[0].type = 'image'; graph.nodes[0].data.value = 'https://example.invalid/input.png'
  graph.nodes[1].type = kind
  graph.nodes[1].data.params = kind === 'highDefinitionTool' ? { resolution: '4K' } : { zoom: 5, horizontalAngle: 90, verticalAngle: 0 }
  graph.edges[0].sourceHandle = 'image_source'; graph.edges[0].targetHandle = 'image_target'
  const session = f.service.open(f.lease), quote = await session.quote()
  await session.submit(quote)
  const record = f.manager.records()[0], [output] = record.intent.payload.data.childNodeIds as string[]
  expect(f.snapshot().graph.nodes.find(node => node.id === output)).toMatchObject({ type: 'image', data: { type: 'tool', value: '' } })
  expect(f.snapshot().graph.edges.find(edge => edge.target === output)).toMatchObject({ source: 'tool', sourceHandle: 'image_source', targetHandle: 'image_target' })
})

vi.mock('@/services/upload/uploadFile', () => ({ uploadFile: vi.fn() }))

const source = 'https://example.invalid/picture.png'
const maskUrl = 'https://example.invalid/mask.jpg'
const painting = { kind: 'inpaint', source, prompt: '  恢复背景  ', resolution: '2K', mask: new Blob(['mask'], { type: 'image/jpeg' }) } as const
function picture(kind: string) {
  const f = setup()
  const graph = f.snapshot().graph
  graph.nodes[0].type = 'image'
  graph.nodes[0].data.value = source
  graph.nodes[1].type = kind
  graph.nodes[1].data.params = {}
  Object.assign(graph.edges[0], { sourceHandle: 'image_source', targetHandle: 'image_target' })
  vi.mocked(uploadFile).mockReset()
  return f
}

it('never uploads a mask or creates a child on an inpainting quote, cancellation or lost grant', async () => {
  const f = picture('imageInpaintTool')
  const editor = f.service.open(f.lease, painting)
  const quote = await editor.quote()
  expect(f.state.requests[0].body).toEqual({ type: 'PARTIAL_REDRAWING', nodeId: 'tool', expectedCanvasVersion: '8',
    data: { imageUrl: source, imageParam: { resolution: '2K' }, editorImageInputs: [
      { edgeId: 'input', edgeRevision: '1', sourceNodeId: 'video', url: source },
    ] } })
  await editor.close()
  await expect(editor.submit(quote)).rejects.toThrow()
  const next = f.service.open(f.lease, painting)
  const second = await next.quote()
  f.state.active = false
  await expect(next.submit(second)).rejects.toThrow('lease lost')
  expect(uploadFile).not.toHaveBeenCalled()
  expect(f.commit).not.toHaveBeenCalled()
})

it('uploads only under the original reservation and binds a single verified output to the final price', async () => {
  const f = picture('imageInpaintTool')
  vi.mocked(uploadFile).mockResolvedValue({ url: maskUrl })
  const execute = vi.spyOn(f.lease, 'execute')
  const editor = f.service.open(f.lease, painting)
  const quote = await editor.quote()
  await editor.submit(quote)
  const [record] = f.manager.records()
  expect(execute.mock.calls[0][0]).toEqual(['tool', record.intent.payload.data.childNodeIds![0], 'video'])
  expect(uploadFile).toHaveBeenCalledExactlyOnceWith(expect.any(File), expect.objectContaining({
    actorUserId: '42', canvasOwnerId: '42', canvasId: '9', signal: expect.any(AbortSignal),
  }))
  expect(record.intent.payload.data).toMatchObject({ prompt: '恢复背景', imageUrl: source,
    imageParam: { maskImageUrl: maskUrl, resolution: '2K' }, childNodeIds: [expect.any(String)] })
  expect(f.state.requests[1].body).toMatchObject({ data: record.intent.payload.data })
})

it('rejects a changed picture after quoting and before the first graph write', async () => {
  const f = picture('imageInpaintTool')
  const editor = f.service.open(f.lease, painting)
  const quote = await editor.quote()
  f.snapshot().edgeRevisions.input = '2'
  await expect(editor.submit(quote)).rejects.toThrow()
  expect(uploadFile).not.toHaveBeenCalled()
  expect(f.commit).not.toHaveBeenCalled()
})

it('releases only the staged output when the mask transfer fails', async () => {
  const f = picture('imageInpaintTool')
  vi.mocked(uploadFile).mockRejectedValue(new Error('upload failed'))
  const editor = f.service.open(f.lease, painting)
  await expect(editor.submit(await editor.quote())).rejects.toThrow('upload failed')
  expect(f.snapshot().graph.nodes.map(node => node.id)).toEqual(['video', 'tool'])
  expect(f.manager.records()).toEqual([])
})

it('keeps extension geometry immutable through both quotes and does not upload an image', async () => {
  const f = picture('sizeAdaptTool')
  const imageParam = { resolution: '1K', aspectRatio: 'custom', canvasSize: { width: 1600, height: 900 },
    imageLayout: [{ left: 40, top: -12, width: 1100, height: 1000 }] }
  const editor = f.service.open(f.lease, { kind: 'extension', source, imageParam })
  const quote = await editor.quote()
  imageParam.imageLayout[0].left = 301
  await editor.submit(quote)
  expect(f.manager.records()[0].intent.payload).toMatchObject({ type: 'IMAGE_SIZE_ADAPTATION', data: {
    imageUrlList: [source], imageParam: { imageLayout: [{ left: 40, top: -12 }] }, childNodeIds: [expect.any(String)],
  } })
  expect(uploadFile).not.toHaveBeenCalled()
})

it('binds user-requested resized inputs to the live source and selected tool', async () => {
  const f = picture('imageLayoutTool')
  const file = new File(['image'], 'small.png', { type: 'image/png' })
  await expect(prepareLayer(f.lease, source + 'other', file)).rejects.toThrow()
  expect(uploadFile).not.toHaveBeenCalled()
  vi.mocked(uploadFile).mockResolvedValue({ url: maskUrl })
  const execute = vi.spyOn(f.lease, 'execute')
  await expect(prepareLayer(f.lease, source, file)).resolves.toBe(maskUrl)
  expect(execute.mock.calls[0][0]).toEqual(['tool', 'video'])
  expect(f.commit).not.toHaveBeenCalled()
})

it('retries graph recovery after a durable layering receipt without reading or submitting the finished task twice', async () => {
  const f = picture('imageLayoutTool')
  f.snapshot().graph.nodes[1].data.params = { layerPrompt: { version: 1, sourceImage: source, inputSourceImage: source, inputNodeId: 'video',
    inputEdgeId: 'input', maxShortSide: 4320, sourcePreparation: { status: 'ready', width: 1200, height: 800 },
    doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '主体' }] }] } } }
  const editor = f.service.open(f.lease)
  await editor.submit(await editor.quote())
  expect(f.manager.records()[0].intent.payload).toMatchObject({ type: 'IMAGE_LAYERING', data: {
    layerDeliveryVersion: 1, prompt: '主体', childNodeIds: [expect.any(String)],
  } })
  f.resident.recover.mockRejectedValueOnce(new Error('reconnect'))
  await expect(f.service.refresh()).rejects.toThrow('reconnect')
  expect(f.manager.records()[0].task?.status).toBe('SUCCEEDED')
  const calls = f.call.mock.calls.length
  await f.service.refresh()
  expect(f.resident.recover).toHaveBeenCalledTimes(3)
  expect(f.call).toHaveBeenCalledTimes(calls)
  expect(uploadFile).not.toHaveBeenCalled()
})

function redrawFixture() {
  const f = picture('textRedrawTool')
  f.snapshot().graph.nodes[1].data = { params: { resolution: '2K' }, ocrInfo: { status: 'success', taskId: '13', sourceImageUrl: source,
    result: { recTexts: ['旧'], editTexts: ['新'], recPolys: [[[0, 1], [2, 3]]] } } }
  return f
}
function motionFixture(kind: 'imageLipSyncTool' | 'poseTransVideoTool') {
  const f = picture(kind), snapshot = f.snapshot(), graph = snapshot.graph
  const media = kind === 'imageLipSyncTool' ? 'audio' : 'video'
  graph.nodes.push({ id: 'motion', type: media, position: { x: 0, y: 0 }, data: { value: `https://example.invalid/input.${media === 'audio' ? 'mp3' : 'mp4'}` } })
  graph.edges.push({ id: 'motion-edge', source: 'motion', target: 'tool', sourceHandle: `${media}_source`, targetHandle: `${media}_target` })
  snapshot.nodeRevisions.motion = '1'; snapshot.edgeRevisions['motion-edge'] = '1'
  graph.nodes[1].data.params = kind === 'imageLipSyncTool' ? { mode: 'multiple', modelId: 'omni_v15', resolution: '720p',
    prompt: '描述', audioStartSecond: 0, audioEndSecond: 5, selectedCharacterIndexes: [0] } : {}
  if (kind === 'imageLipSyncTool') graph.nodes[1].data.characterInfo = { status: 'success', imageUrl: source,
    maskUrls: ['https://example.invalid/mask.png'], bboxInfo: [[0, 0, 10, 10]] }
  return f
}

it.each([['ocr', 'textRedrawTool', 'TEXT_REDRAWING_OCR'], ['characters', 'imageLipSyncTool', 'SEARCH_CHARACTER']] as const)(
  'submits %s recognition without creating output nodes and keeps duplicate execution blocked', async (kind, nodeType, type) => {
    const f = kind === 'ocr' ? redrawFixture() : motionFixture('imageLipSyncTool')
    expect(f.snapshot().graph.nodes[1].type).toBe(nodeType)
    f.state.nextPrice = 0
    if (kind === 'characters') {
      const params = f.snapshot().graph.nodes[1].data.params as JsonObject
      params.selectedCharacterIndexes = []
    }
    const editor = f.service.open(f.lease, { kind })
    const quote = await editor.quote()
    expect(f.commit).not.toHaveBeenCalled()
    await editor.submit(quote)
    expect(f.commit).not.toHaveBeenCalled()
    expect(f.manager.records()[0].intent.payload).toMatchObject({ type, data: { imageUrlList: [source] } })
    expect(f.manager.records()[0].intent.payload.data).not.toHaveProperty('childNodeIds')
    await expect(f.service.open(f.lease, { kind }).quote()).rejects.toThrow()
  })

it('creates a redraw image only after approval and binds edited OCR to the final quote', async () => {
  const f = redrawFixture(), editor = f.service.open(f.lease)
  const quote = await editor.quote()
  expect(f.commit).not.toHaveBeenCalled()
  await editor.submit(quote)
  const data = f.manager.records()[0].intent.payload.data
  expect(f.manager.records()[0].intent.payload.type).toBe('TEXT_REDRAWING_IMAGE_GENERATION')
  expect(data).toMatchObject({ imageUrl: source, imageParams: { resolution: '2K' },
    editedOcrResult: { recTexts: ['旧'], editTexts: ['新'] }, childNodeIds: [expect.any(String)] })
  expect(f.snapshot().graph.nodes.find(node => node.id === data.childNodeIds![0])?.type).toBe('image')
})

it.each([['imageLipSyncTool', 'IMAGE_LIP_SYNC'], ['poseTransVideoTool', 'POSE_TRANS_VIDEO']] as const)(
  'creates a video output for %s with both source locks held', async (kind, type) => {
    const f = motionFixture(kind), execute = vi.spyOn(f.lease, 'execute'), editor = f.service.open(f.lease)
    const quote = await editor.quote()
    await editor.submit(quote)
    const record = f.manager.records()[0], [output] = record.intent.payload.data.childNodeIds as string[]
    expect(record.intent.payload.type).toBe(type)
    expect(f.snapshot().graph.nodes.find(node => node.id === output)?.type).toBe('video')
    expect(execute.mock.calls[0][0]).toEqual(expect.arrayContaining(['tool', output, 'video', 'motion']))
  })

it('keeps an uncertain OCR intent and resolves it without a second submission after reconnect', async () => {
  const f = redrawFixture(); f.state.nextPrice = 0; f.state.outcome = 'lost'
  const editor = f.service.open(f.lease, { kind: 'ocr' })
  await expect(editor.submit(await editor.quote())).rejects.toThrow('connection lost')
  expect(f.commit).not.toHaveBeenCalled()
  f.state.resolution = 'committed'
  const restored = createNativeToolRuns(new CanvasToolRuns('9', '42', 'test', f.saved, f.call), f.resident)
  await restored.refresh()
  expect(f.manager.records()[0].accepted?.taskId).toBe('77')
  expect(f.state.requests.filter(request => request.path.includes('/external-task?') && !request.path.includes('quote=true'))).toHaveLength(1)
})
