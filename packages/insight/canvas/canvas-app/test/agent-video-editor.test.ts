import { afterEach, expect, it, vi } from 'vitest'
import { observeMediaRemovals, recordMediaRemoval, retainedMedia } from '../src/collaboration/videoEditor/mediaRemoval'
import { createVideoEditorBridge } from '../src/collaboration/videoEditor/bridge'
import { planVideoEditorOutput, videoEditorInputs } from '../src/collaboration/videoEditor/output'
import type { VideoEditorSession } from '../src/collaboration/videoEditor/session'
import type { CanvasSnapshot } from '../src/collaboration/protocol'

const snapshot = (): CanvasSnapshot => ({
  canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: '', collaborationMode: 'COLLAB',
  collaborationVersion: '8', writeProtocol: 'COLLAB', permissions: { canRead: true, canEdit: true, canExecute: true },
  graph: { nodes: [
    { id: 'g', type: 'group', position: { x: 100, y: 200 }, data: {} },
    { id: 'editor', type: 'videoEditorTool', parentId: 'g', position: { x: 20, y: 30 }, width: 300, data: { title: '剪辑' } },
    { id: 'image', type: 'image', position: { x: 0, y: 0 }, data: { title: '图', value: 'https://example.test/image' } },
    { id: 'video', type: 'video', position: { x: 0, y: 0 }, data: { title: '视频', value: 'https://example.test/video' } },
  ], edges: [
    { id: 'v', source: 'video', target: 'editor', targetHandle: 'video_target' },
    { id: 'i', source: 'image', target: 'editor', targetHandle: 'image_target' },
  ] }, nodeRevisions: { editor: '4' }, edgeRevisions: { i: '2', v: '2' },
})
const session = (): VideoEditorSession => ({
  canvasId: '1', nodeId: 'editor', actorUserId: '2', environment: 'test', isOwner: true, initialMedia: [],
  assertActive: vi.fn(), recordActivity: vi.fn(), subscribe: () => () => {},
  getProject: vi.fn(async () => null), saveProject: vi.fn(async value => value),
  upload: vi.fn(async () => 'https://example.test/output'), attachExport: vi.fn(async () => {}),
})
afterEach(() => vi.unstubAllGlobals())

it('collects the baseline input list in image then video order', () => {
  expect(videoEditorInputs(snapshot(), 'editor')).toEqual([
    { id: 'canvas_image_i', url: 'https://example.test/image', mediaType: 'image', name: '图', source: 'canvas_input' },
    { id: 'canvas_video_v', url: 'https://example.test/video', mediaType: 'video', name: '视频', source: 'canvas_input' },
  ])
})

it('does not import media through virtual nodes or virtual edges', () => {
  const graph = snapshot()
  graph.graph.virtualNodes = [{ id: 'virtual', type: 'image', position: { x: 0, y: 0 }, data: { value: 'https://example.test/virtual' } }]
  graph.graph.virtualEdges = [
    { id: 've', source: 'image', target: 'editor', targetHandle: 'image_target' },
    { id: 'vv', source: 'virtual', target: 'editor', targetHandle: 'image_target' },
  ]
  graph.graph.edges.push({ id: 'rv', source: 'virtual', target: 'editor', targetHandle: 'image_target' })
  expect(videoEditorInputs(graph, 'editor').map(item => item.id)).toEqual(['canvas_image_i', 'canvas_video_v'])
})

it.each(['audio', 'video'] as const)('plans a %s export as one source update, result and connection', (kind) => {
  const state = snapshot()
  const operations = planVideoEditorOutput(state, 'editor', { url: 'https://example.test/output', mediaType: kind },
    { modelsMap: {}, modelNodePermission: null }, { node: 'result', edge: 'new-edge' }, '2026-12-24T00:00:00.000Z')
  expect(operations).toMatchObject([
    { type: 'createNode', nodeId: 'result', nodeType: kind, position: { x: 870, y: 230 }, data: { type: 'tool', value: 'https://example.test/output' } },
    { type: 'createEdge', edgeId: 'new-edge', sourceNodeId: 'editor', targetNodeId: 'result', sourceHandle: kind + '_source', targetHandle: kind + '_target' },
    { type: 'patchNode', nodeId: 'editor', nodeRevision: '4', patch: { data: { value: 'https://example.test/output', params: { lastExportMediaType: kind } } } },
  ])
  expect(state.graph.nodes[1].data).toEqual({ title: '剪辑' })
})

it('rejects stale, protected and malformed outputs', () => {
  for (const invalid of ['revision', 'protected', 'node', 'url', 'edge'] as const) {
    const state = snapshot()
    if (invalid === 'revision') delete state.nodeRevisions.editor
    if (invalid === 'protected') state.graph.nodes[1].editable = false
    if (invalid === 'node') state.graph.nodes[1].type = 'imageEditorTool'
    expect(() => planVideoEditorOutput(state, 'editor', { url: invalid === 'url' ? 'blob:local' : 'https://example.test/output', mediaType: 'video' },
      { modelsMap: {}, modelNodePermission: null }, { node: 'result', edge: invalid === 'edge' ? 'i' : 'new-edge' }, '2026-12-24T00:00:00Z')).toThrow()
  }
})

it('binds project calls to the original node and refuses completion after lock loss', async () => {
  const s = session()
  let active = true
  const bridge = createVideoEditorBridge(s, () => active)
  const deferred = Promise.withResolvers<unknown>()
  vi.mocked(s.getProject).mockReturnValue(deferred.promise)
  expect(() => bridge.getProject({ canvasId: '1', nodeId: 'other' })).toThrow()
  const pending = bridge.getProject({ canvasId: '1', nodeId: 'editor' })
  active = false
  deferred.resolve(null)
  await expect(pending).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
  await expect(bridge.saveProject({ canvasId: '1', nodeId: 'editor', document: { schemaVersion: 1, metadata: { name: '测试' },
    settings: { fps: 30, canvasWidth: 1920, canvasHeight: 1080 }, currentSceneId: 'scene', clips: [] }, mediaRefs: [] })).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
  expect(s.saveProject).not.toHaveBeenCalled()
})

it('blocks an empty editor from saving when the original project could not be read', async () => {
  const s = session()
  vi.mocked(s.getProject).mockRejectedValue(new Error('网络故障'))
  const bridge = createVideoEditorBridge(s, () => true)
  await expect(bridge.getProject({ canvasId: '1', nodeId: 'editor' })).rejects.toThrow('网络故障')
  await expect(bridge.saveProject({ canvasId: '1', nodeId: 'editor', document: { schemaVersion: 1, metadata: { name: '空工程' },
    settings: { fps: 30, canvasWidth: 1920, canvasHeight: 1080 }, currentSceneId: 'scene', clips: [] }, mediaRefs: [] }))
    .rejects.toMatchObject({ code: 'EDITOR_PROJECT_UNAVAILABLE' })
  expect(s.saveProject).not.toHaveBeenCalled()
})

it('reads the original project only once and rejects malformed data', async () => {
  const s = session()
  const bridge = createVideoEditorBridge(s, () => true)
  expect(await bridge.getProject({ canvasId: '1', nodeId: 'editor' })).toBeNull()
  expect(await bridge.getProject({ canvasId: '1', nodeId: 'editor' })).toBeNull()
  expect(s.getProject).toHaveBeenCalledOnce()
  const bad = session()
  vi.mocked(bad.getProject).mockResolvedValue({ canvasId: '1', nodeId: 'editor', document: {} })
  await expect(createVideoEditorBridge(bad, () => true).getProject({ canvasId: '1', nodeId: 'editor' }))
    .rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
})

it('refuses to open or overwrite unsupported and unrestorable projects', async () => {
  const valid = { schemaVersion: 1, metadata: { name: '已有工程' },
    settings: { fps: 30, canvasWidth: 1920, canvasHeight: 1080 },
    currentSceneId: 'scene', clips: [], scenes: [{ id: 'scene', name: '主场景',
      tracks: { main: { id: 'main', elements: [] }, overlay: [], audio: [] } }] }
  for (const document of [
    { ...valid, scenes: undefined, clips: [{ id: 'old', mediaId: 'media', startMs: 0, durationMs: 100, track: 'video' }] },
    { ...valid, schemaVersion: 2 },
    { ...valid, opencutSerialized: { version: 32, scenes: valid.scenes } },
    { ...valid, opencutSerialized: { version: 31, scenes: [{ id: 'invalid', tracks: {} }] } },
    { ...valid, opencutSerialized: { version: 31, scenes: 'bad' } },
    { ...valid, opencutSerialized: { version: 31, scenes: { length: 1 } } },
    { ...valid, opencutSerialized: { version: 31, scenes: valid.scenes, currentSceneId: 'missing' } },
    { ...valid, opencutSerialized: { version: 31, scenes: valid.scenes, settings: { canvasSize: {} } } },
    { ...valid, currentSceneId: 'missing' },
  ]) {
    const s = session()
    vi.mocked(s.getProject).mockResolvedValue({ canvasId: '1', nodeId: 'editor', createdAt: 'a', updatedAt: 'b', document, mediaRefs: [] })
    const bridge = createVideoEditorBridge(s, () => true)
    await expect(bridge.getProject({ canvasId: '1', nodeId: 'editor' })).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
    await expect(bridge.saveProject({ canvasId: '1', nodeId: 'editor', document: valid, mediaRefs: [] }))
      .rejects.toMatchObject({ code: 'EDITOR_PROJECT_UNAVAILABLE' })
    expect(s.saveProject).not.toHaveBeenCalled()
  }
  const s = session()
  const bridge = createVideoEditorBridge(s, () => true)
  await bridge.getProject({ canvasId: '1', nodeId: 'editor' })
  await expect(bridge.saveProject({ canvasId: '1', nodeId: 'editor',
    document: { ...valid, schemaVersion: 2 }, mediaRefs: [] })).rejects.toMatchObject({ code: 'EDITOR_PROJECT_UNAVAILABLE' })
  expect(s.saveProject).not.toHaveBeenCalled()
  vi.mocked(s.saveProject).mockResolvedValue({ canvasId: '1', nodeId: 'editor', createdAt: 'a', updatedAt: 'b', document: valid, mediaRefs: [] })
  await expect(bridge.saveProject({ canvasId: '1', nodeId: 'editor', document: valid, mediaRefs: [] })).resolves.toMatchObject({ document: valid })
})

it('preserves media references that the editor could not download before saving', async () => {
  const s = session()
  const document = { schemaVersion: 1, metadata: { name: '原工程' },
    settings: { fps: 30, canvasWidth: 1920, canvasHeight: 1080 }, currentSceneId: 'scene', clips: [],
    scenes: [{ id: 'scene', name: '主场景', tracks: { main: { id: 'main', elements: [] }, overlay: [], audio: [] } }] }
  const missing = { id: 'missing', url: 'https://example.test/missing.mp4', mediaType: 'video' as const }
  const current = { id: 'current', url: 'https://example.test/current.mp4', mediaType: 'video' as const }
  vi.mocked(s.getProject).mockResolvedValue({ canvasId: '1', nodeId: 'editor',
    createdAt: 'a', updatedAt: 'b', document, mediaRefs: [missing] })
  vi.mocked(s.saveProject).mockImplementation(async value => ({ canvasId: '1', nodeId: 'editor',
    createdAt: 'a', updatedAt: 'b', ...value }))
  const bridge = createVideoEditorBridge(s, () => true, { localProjectId: 'instance' })
  await bridge.getProject({ canvasId: '1', nodeId: 'editor' })
  await bridge.saveProject({ canvasId: '1', nodeId: 'editor', document, mediaRefs: [current] })
  expect(s.saveProject).toHaveBeenCalledWith({ document, mediaRefs: [missing, current] })
  await expect(bridge.saveProject({ canvasId: '1', nodeId: 'editor', document,
    mediaRefs: [{ ...missing, url: 'https://example.test/old.mp4' }] })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  expect(s.saveProject).toHaveBeenCalledOnce()
  const dispose = observeMediaRemovals('instance')
  try {
    recordMediaRemoval('instance', current.id, true)
    expect(retainedMedia('other', document, [current])).toEqual([current])
    expect(retainedMedia('instance', { ...document, opencutSerialized: { scenes: [{ mediaId: current.id }] } }, [current])).toEqual([current])
    recordMediaRemoval('instance', current.id, false)
    expect(retainedMedia('instance', document, [current])).toEqual([current])
    recordMediaRemoval('instance', current.id, true)
    await bridge.saveProject({ canvasId: '1', nodeId: 'editor', document, mediaRefs: [] })
    expect(s.saveProject).toHaveBeenLastCalledWith({ document, mediaRefs: [missing] })
  } finally { dispose() }
})

it('reads the requested actor’s library through the desktop proxy', async () => {
  const s = session()
  const fetch = vi.fn(async () => Response.json({ code: 'SUCCESS', data: {
    dataList: [{ id: '42', type: 2, fileUrl: 'https://example.test/video', name: '素材' }], total: 1,
  } }))
  vi.stubGlobal('fetch', fetch)
  const list = await createVideoEditorBridge(s, () => true).listAssets({ page: 1, pageSize: 20, mediaType: 'video' })
  expect(list.list).toMatchObject([{ id: '42', url: 'https://example.test/video', mediaType: 'video', name: '素材' }])
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/material-server/asset/aggregateQuery'), expect.objectContaining({
    headers: expect.any(Headers),
  }))
  expect((fetch.mock.calls[0][1] as RequestInit).headers).toHaveProperty('get')
  expect(((fetch.mock.calls[0][1] as RequestInit).headers as Headers).get('x-canvas-actor')).toBe('2')
})

it('waits for the canvas result before confirming export to the baseline editor', async () => {
  const s = session()
  const pending = Promise.withResolvers<void>()
  vi.mocked(s.attachExport).mockReturnValueOnce(pending.promise)
  const bridge = createVideoEditorBridge(s, () => true)
  const output = bridge.uploadExport(new Blob(['file']), { filename: 'test.mp4', mediaType: 'video' })
  await vi.waitFor(() => expect(s.attachExport).toHaveBeenCalledOnce())
  pending.reject(new Error('画布写入失败'))
  await expect(output).rejects.toThrow('画布写入失败')
})


it('accepts service createTime and updateTime fields without replacing the project', async () => {
  const s = session()
  const document = { schemaVersion: 1, metadata: { name: '已有工程' },
    settings: { fps: 30, canvasWidth: 1920, canvasHeight: 1080 }, currentSceneId: 'scene', clips: [],
    scenes: [{ id: 'scene', name: '主场景', tracks: { main: { id: 'main', elements: [] }, overlay: [], audio: [] } }] }
  vi.mocked(s.getProject).mockResolvedValue({ canvasId: '1', nodeId: 'editor', createTime: 'created', updateTime: 'updated', document, mediaRefs: [] })
  await expect(createVideoEditorBridge(s, () => true).getProject({ canvasId: '1', nodeId: 'editor' }))
    .resolves.toMatchObject({ createdAt: 'created', updatedAt: 'updated', document })
})
