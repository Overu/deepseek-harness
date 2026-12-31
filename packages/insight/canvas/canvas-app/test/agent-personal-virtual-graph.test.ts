import { beforeEach, expect, it, vi } from 'vitest'
const api = vi.hoisted(() => ({ graph: vi.fn(), update: vi.fn(), save: vi.fn() }))
vi.mock('@/api/workflow', () => ({ getFlowData: api.graph, updateCanvas: api.update, saveFlow: api.save, excuteWorkFlow: vi.fn() }))
vi.mock('@/api/asset', () => ({ getAvailableCapacity: vi.fn() }))
vi.mock('@/components/canvasFlow/utils/mediaDimensionLoader', () => ({ loadIntrinsicMediaDimensions: vi.fn().mockResolvedValue(null) }))
vi.mock('@/utils', () => ({ isSvgImageUrl: () => false, compressImage: vi.fn() }))
vi.mock('@/store/flowStore', () => { throw new Error('Unexpected UI Store import') })
vi.mock('@/routes', () => { throw new Error('Unexpected router import') })
import { createFlowStoreApi, buildSingleWorkflowPayload } from '../legacy/src/store/flowStoreCore'
import { loadNativeCanvas } from '../src/canvas-initialization'
import util from '../legacy/src/components/canvasFlow/utils/util'
const node = (id: string, type = 'text', parentId?: string) => ({ id, type, position: { x: 1, y: 2 }, ...(parentId ? { parentId } : {}), data: { title: id, value: 'value', params: { model: 'fixture' } } })
const edge = (id: string, source: string, target: string) => ({ id, source, target })
const graph = () => ({ nodes: [node('a', 'text', 'g'), node('b')], edges: [edge('ordinary', 'a', 'b')], virtualNodes: [node('g', 'group'), node('v', 'image')], virtualEdges: [edge('virtual', 'v', 'b')], futureMeta: { value: 42 } })
const row = (value: unknown) => ({ data: JSON.stringify(value), taskStatus: 'FINISHED', versionNumber: '18', name: 'x' })
beforeEach(() => {
  vi.clearAllMocks()
  api.graph.mockImplementation(async () => ({ code: 'SUCCESS', data: row(graph()) }))
  api.update.mockResolvedValue({ code: 'SUCCESS', data: { versionNumber: '19' } })
  api.save.mockResolvedValue({ code: 'SUCCESS', data: { versionNumber: '20' } })
})
it('restores only completed editor outputs missing their media state on reload', async () => {
  const media = (id: string) => ({ ...node(id, 'video'), data: { type: 'tool', value: 'https://example.test/clip.mp4' } })
  const active = media('active')
  const taskInfo = { status: 'running', taskId: 'task' }
  api.graph.mockResolvedValueOnce({ code: 'SUCCESS', data: row({
    nodes: [node('editor', 'videoEditorTool'), media('clip'), media('unrelated'), { ...active, data: { ...active.data, taskInfo } }],
    edges: [edge('export', 'editor', 'clip'), edge('running', 'editor', 'active')],
  }) })
  const { nodes } = JSON.parse((await loadNativeCanvas('9')).data)
  expect(nodes[1].data).toMatchObject({ taskInfo: { status: 'success' }, product: [{ value: 'https://example.test/clip.mp4' }] })
  expect(nodes[2].data.taskInfo).toBeUndefined()
  expect(nodes[3].data.taskInfo).toEqual(taskInfo)
})

it('loads virtual collections and keeps metadata in undo and redo saves', async () => {
  const input = await loadNativeCanvas('9')
  const store = createFlowStoreApi()
  store.setState({ canvasId: '9' })
  store.getState().actions.init(input, undefined, { persistMediaInitialization: false })
  const state = () => store.getState()
  expect(state().nodes.map(n => n.id)).toEqual(['g', 'a', 'b', 'v'])
  expect(state().graphMetadata).toEqual({ futureMeta: { value: 42 } })
  expect(state().edges).toHaveLength(2)
  state().actions.updateNodeData('b', { ...state().nodes.find(n => n.id === 'b')!.data, title: 'updated' }, true, false)
  state().actions.undo()
  await state().actions.awaitMutationsIdle()
  state().actions.redo()
  await state().actions.awaitMutationsIdle()
  expect(api.save).toHaveBeenCalledTimes(2)
  const saved = api.save.mock.calls.map(([payload]) => JSON.parse(payload.data))
  expect(saved.map(g => g.nodes.find((n: { id: string }) => n.id === 'b').data.title)).toEqual(['b', 'updated'])
  for (const value of saved) {
    expect(value.futureMeta).toEqual({ value: 42 })
    expect(value.nodes.map((n: { id: string }) => n.id)).toEqual(['a', 'b'])
    expect(value.virtualNodes.map((n: { id: string }) => n.id)).toEqual(['g', 'v'])
    expect(value.edges.map((e: { id: string }) => e.id)).toEqual(['ordinary'])
    expect(value.virtualEdges.map((e: { id: string }) => e.id)).toEqual(['virtual'])
    expect(value.virtualNodes[0].data.virtual).toBeUndefined()
  }
})
it('rejects duplicate IDs, missing endpoints and invalid parent cycles before initialization', async () => {
  for (const bad of [
    { ...graph(), virtualNodes: [node('a')] },
    { ...graph(), virtualEdges: [edge('broken', 'missing', 'b')] },
    { ...graph(), virtualNodes: [node('g', 'group', 'g')] },
    { ...graph(), virtualNodes: [node('g', 'text')] },
    { ...graph(), virtualEdges: [edge('ordinary', 'v', 'b')] },
  ]) {
    api.graph.mockResolvedValueOnce({ code: 'SUCCESS', data: row(bad) })
    await expect(loadNativeCanvas('9')).rejects.toThrow()
  }
})
it('excludes virtual inputs from workflow and source parameter resolution', async () => {
  const input = await loadNativeCanvas('9')
  const store = createFlowStoreApi()
  store.getState().actions.init(input, undefined, { persistMediaInitialization: false })
  const { nodes, edges } = store.getState()
  expect(buildSingleWorkflowPayload('9', nodes, edges, 'b').workflowData.nodes.map(n => n.id)).toEqual(['a', 'b'])
  expect(buildSingleWorkflowPayload('9', nodes, edges, 'b').workflowData.edges.map(e => e.id)).toEqual(['ordinary'])
  expect(util.getSourceMap(nodes, edges, 'b').mediaByTypeCounts.images).toBe(0)
})
it('keeps the new parameter value when both old and new keys exist', async () => {
  const source = graph()
  Object.assign(source.nodes[1].data.params, { times: 2, gen_count: 5 })
  api.graph.mockResolvedValueOnce({ code: 'SUCCESS', data: row(source) })
  const input = await loadNativeCanvas('9')
  const store = createFlowStoreApi()
  store.getState().actions.init(input, undefined, { persistMediaInitialization: false })
  expect(store.getState().nodes.find(n => n.id === 'b')?.data.params).toMatchObject({ gen_count: 5 })
})

it('splits personal incremental edges and virtual additions without persisting display markers', async () => {
  const input = await loadNativeCanvas('9')
  const store = createFlowStoreApi()
  store.setState({ canvasId: '9' })
  store.getState().actions.init(input, undefined, { persistMediaInitialization: false })
  const { nodes, edges } = store.getState()
  await store.getState().actions.partialUpdate('9', { addNodes: [nodes.find(n => n.id === 'v')!], allEdges: edges })
  const payload = api.update.mock.calls.at(-1)![0]
  expect(payload.addNodes).toEqual([])
  expect(JSON.parse(payload.addVirtualNodes[0])).not.toHaveProperty('data.virtual')
  expect(payload.edges.map((item: { id: string }) => item.id)).toEqual(['ordinary'])
  expect(payload.virtualEdges.map((item: { id: string }) => item.id)).toEqual(['virtual'])
  expect(payload.virtualEdges[0]).not.toHaveProperty('data.virtual')
})

it('deletes a group, all descendants and their connected edges together', async () => {
  const store = createFlowStoreApi()
  store.setState({ canvasId: '9', versionNumber: '18', nodes: [node('root', 'group'), node('nested', 'group', 'root'), node('child', 'text', 'nested'), node('out')], edges: [edge('group-edge', 'root', 'out'), edge('child-edge', 'child', 'out')] })
  store.getState().actions.deleteGroupNode('root')
  await store.getState().actions.awaitMutationsIdle()
  expect(store.getState().nodes.map(n => n.id)).toEqual(['out'])
  expect(store.getState().edges).toEqual([])
  expect(api.update.mock.calls.at(-1)![0].deleteNodeIds).toEqual(['root', 'nested', 'child'])
})

it('round-trips a personal workflow including virtual nodes and connections', async () => {
  const { restoreCanvasGraph, serializeCanvasGraph } = await import('../legacy/src/components/canvasFlow/utils/virtualGraph')
  const original = restoreCanvasGraph(graph())
  const saved = JSON.parse(JSON.stringify(serializeCanvasGraph(original.nodes, original.edges)))
  const reopened = restoreCanvasGraph(saved)
  const store = createFlowStoreApi()
  store.setState({ canvasId: '9', versionNumber: '18' })
  await store.getState().actions.addTemplate(reopened.nodes, reopened.edges)
  const loaded = store.getState()
  expect(loaded.nodes).toHaveLength(4)
  expect(loaded.edges).toHaveLength(2)
  expect(loaded.nodes.filter(n => n.data.virtual === true)).toHaveLength(2)
  expect(loaded.edges.filter(e => e.data?.virtual === true)).toHaveLength(1)
  const payload = api.update.mock.calls.at(-1)![0]
  expect(payload.addNodes).toHaveLength(2)
  expect(payload.addVirtualNodes).toHaveLength(2)
  expect(payload.edges).toHaveLength(1)
  expect(payload.virtualEdges).toHaveLength(1)
  const group = loaded.nodes.find(n => n.type === 'group')!
  expect(loaded.nodes.find(n => n.data.title === 'a')?.parentId).toBe(group.id)
})

it('preserves explicit values when migrating an older combined size', async () => {
  const source = graph()
  Object.assign(source.nodes[1].data.params, { size: '720p 5', resolution: '1080p', duration: 8 })
  api.graph.mockResolvedValueOnce({ code: 'SUCCESS', data: row(source) })
  const input = await loadNativeCanvas('9')
  const store = createFlowStoreApi()
  store.getState().actions.init(input, undefined, { persistMediaInitialization: false })
  expect(store.getState().nodes.find(n => n.id === 'b')?.data.params).toMatchObject({ resolution: '1080p', duration: 8 })
})

it('refuses ungrouping when it would move a protected child', async () => {
  const store = createFlowStoreApi()
  store.setState({ canvasId: '9', versionNumber: '18', nodes: [node('g', 'group'), { ...node('child', 'text', 'g'), editable: false }] })
  const before = structuredClone(store.getState().nodes)
  store.getState().actions.ungroupNodes('g')
  await store.getState().actions.awaitMutationsIdle()
  expect(api.update).not.toHaveBeenCalled()
  expect(store.getState().nodes).toEqual(before)
})

it('refuses regrouping when it would move an unselected protected sibling', async () => {
  const store = createFlowStoreApi()
  const nodes = [node('g', 'group'), node('a', 'text', 'g'), { ...node('locked', 'text', 'g'), editable: false }, node('b')]
  store.setState({ canvasId: '9', versionNumber: '18', nodes })
  const before = structuredClone(nodes)
  store.getState().actions.groupNodes([nodes[1], nodes[3]])
  await store.getState().actions.awaitMutationsIdle()
  expect(api.update).not.toHaveBeenCalled()
  expect(store.getState().nodes).toEqual(before)
})

it('migrates combined size when new fields do not exist', async () => {
  const source = graph()
  Object.assign(source.nodes[1].data.params, { size: '720p 5' })
  api.graph.mockResolvedValueOnce({ code: 'SUCCESS', data: row(source) })
  const input = await loadNativeCanvas('9')
  const store = createFlowStoreApi()
  store.getState().actions.init(input, undefined, { persistMediaInitialization: false })
  expect(store.getState().nodes.find(n => n.id === 'b')?.data.params).toMatchObject({ resolution: '720p', duration: 5 })
})

it('omits source root metadata from a shared or derived graph', async () => {
  const { restoreCanvasGraph, serializeCanvasGraph } = await import('../legacy/src/components/canvasFlow/utils/virtualGraph')
  const source = graph()
  const restored = restoreCanvasGraph(source)
  const derived = serializeCanvasGraph(restored.nodes, restored.edges)
  expect(derived).not.toHaveProperty('futureMeta')
  expect(derived.virtualNodes).toHaveLength(2)
  expect(derived.virtualEdges).toHaveLength(1)
})

it('preserves unknown strings and loads audio without legacy senior parameters', async () => {
  const source = graph()
  source.nodes[1].type = 'audio'
  Object.assign(source.nodes[1].data.params, { extension: 'keep p raw' })
  api.graph.mockResolvedValueOnce({ code: 'SUCCESS', data: row(source) })
  const input = await loadNativeCanvas('9')
  const store = createFlowStoreApi()
  store.getState().actions.init(input, undefined, { persistMediaInitialization: false })
  expect(store.getState().nodes.find(n => n.id === 'b')?.data.params).toEqual({ model: 'fixture', extension: 'keep p raw' })
})

it('keeps upload files in memory but removes them from personal and virtual persistence and loaded JSON', async () => {
  const { default: toolUtil } = await import('../legacy/src/components/canvasFlow/utils/toolUtil')
  const file = new File(['image'], 'sample.png', { type: 'image/png' })
  const normal = { ...node('image', 'image'), data: { ...node('image', 'image').data, tempFile: file, value: 'saved-url' } }
  const virtual = { ...node('virtual-image', 'image'), data: { ...normal.data, virtual: true } }
  await toolUtil.saveCanvas('9', [normal, virtual], [], '18', undefined, false)
  const saved = JSON.parse(api.save.mock.calls.at(-1)![0].data)
  expect(saved.nodes[0].data).not.toHaveProperty('tempFile')
  expect(saved.virtualNodes[0].data).not.toHaveProperty('tempFile')
  expect(normal.data.tempFile).toBe(file)
  await toolUtil.partialUpdate('9', { updateNodes: [normal], addNodes: [virtual] }, '18', undefined, false)
  const update = api.update.mock.calls.at(-1)![0]
  expect(JSON.parse(update.updateNodes[0]).data).not.toHaveProperty('tempFile')
  expect(JSON.parse(update.addVirtualNodes[0]).data).not.toHaveProperty('tempFile')
  const { restoreCanvasGraph } = await import('../legacy/src/components/canvasFlow/utils/virtualGraph')
  const restored = restoreCanvasGraph({ nodes: [{ ...normal, data: { ...normal.data, tempFile: {} } }], edges: [] })
  expect(restored.nodes[0].data).toMatchObject({ value: 'saved-url' })
  expect(restored.nodes[0].data).not.toHaveProperty('tempFile')
})
