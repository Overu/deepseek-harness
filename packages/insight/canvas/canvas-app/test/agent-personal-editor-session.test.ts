import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Node, Edge } from '@xyflow/react'
import { createVideoEditorBridge } from '../src/collaboration/videoEditor/bridge'
import { createTestLockManager } from './lock-manager-fixture'

const { fixtures } = vi.hoisted(() => ({ fixtures: { node: { id: 'desk', type: 'directorDeskTool', position: { x: 0, y: 0 }, data: { params: {} as Record<string, unknown> } }, user: '42', binding: {} as any, request: vi.fn(), upload: vi.fn(), partial: vi.fn(), update: vi.fn(), payloads: [] as unknown[] } }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => fixtures.binding }))
vi.mock('@/components/canvasFlow/utils/mediaDimensionLoader', () => ({ loadIntrinsicMediaDimensions: async () => ({ width: 100, height: 80 }) }))
vi.mock('@/services/upload/uploadFile', () => ({ uploadFile: fixtures.upload }))
vi.mock('../src/request', () => ({ request: fixtures.request }))
import { personalDirectorSession, personalVideoSession } from '../legacy/src/components/canvasFlow/customNode/tool/PersonalLocalEditor'

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('navigator', { locks: createTestLockManager() })
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) })
  vi.stubGlobal('window', { localStorage })
  fixtures.upload.mockReset().mockResolvedValue({ url: 'https://example.test/result.mp4' })
  fixtures.user = '42'
  fixtures.node = { id: 'desk', type: 'directorDeskTool', position: { x: 0, y: 0 }, data: { params: {} } }
  fixtures.payloads.length = 0
  fixtures.partial.mockReset().mockImplementation(async (_id, payload, _options, _actor, _environment, onConfirmed) => {
    fixtures.payloads.push(typeof payload === 'function' ? payload() : payload)
    await onConfirmed?.()
  })
  fixtures.update.mockReset()
  fixtures.request.mockReset()
  const state = { canvasId: '17', readOnly: false, versionConflict: false, versionNumber: 1, edges: [] as Edge[], modelsMap: {}, modelNodePermission: null, nodes: [fixtures.node] as Node[], actions: { partialUpdate: fixtures.partial, updateNodeData: fixtures.update,
    setNodes: (nodes: Node[]) => { state.nodes = nodes }, setEdges: (edges: Edge[]) => { state.edges = edges }, recordSnapshot: vi.fn() } }
  fixtures.update.mockImplementation((id: string, data: Record<string,
    unknown>) => { state.nodes = state.nodes.map(node => node.id === id ? { ...node, data } : node) })
  fixtures.binding = { canvasId: '17', store: { getState: () => state, subscribe: () => () => {} } }
  vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:export' }; static revokeObjectURL() {} })
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ userId: '42', environment: 'test' }) })))
})

describe('personal editor sessions', () => {
  it('refuses a director project with unknown curves before opening', async () => {
    fixtures.node.data.params.directorProject = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: { encoding: 'compact-v2' } }
    await expect(personalDirectorSession('desk')).rejects.toThrow('导演台工程格式不受支持')
    expect(fixtures.partial).not.toHaveBeenCalled()
  })

  it('saves a supported director project with the current canvas and preserves sibling parameters', async () => {
    fixtures.node.data.params.other = 'keep'
    const session = await personalDirectorSession('desk')
    const project = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: null }
    await session.saveProject(project as never)
    expect(fixtures.partial).toHaveBeenCalledWith('17', expect.any(Function), undefined, '42', 'test', expect.any(Function))
    expect(fixtures.payloads).toEqual([{ updateNodes: [{ id: 'desk', data: { params: { other: 'keep', directorProject: project } } }] }])
    expect(fixtures.update).toHaveBeenCalledOnce()
  })

  it('blocks reopening a director project after an unconfirmed save', async () => {
    fixtures.partial.mockRejectedValue(new Error('connection lost'))
    const session = await personalDirectorSession('desk')
    const project = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: null }
    await expect(session.saveProject(project as never)).rejects.toThrow('connection lost')
    await expect(personalDirectorSession('desk')).rejects.toThrow('保存结果未确认')
    expect(fixtures.partial).toHaveBeenCalledOnce()
  })

  it('clears a director save marker when the server rejects the write', async () => {
    fixtures.partial.mockRejectedValue(Object.assign(new Error('denied'), { requestPhase: 'rejected' }))
    const session = await personalDirectorSession('desk')
    const project = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: null }
    await expect(session.saveProject(project as never)).rejects.toThrow('denied')
    await expect(personalDirectorSession('desk')).resolves.toBeDefined()
  })

  it('rejects a changed login before project persistence', async () => {
    const session = await personalDirectorSession('desk')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ userId: '43', environment: 'test' }) })))
    const project = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: null }
    await expect(session.saveProject(project as never)).rejects.toThrow('登录账号已变化')
    expect(fixtures.partial).not.toHaveBeenCalled()
  })

  it('binds the video project request to the verified desktop account', async () => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    fixtures.request.mockResolvedValue({ code: 'SUCCESS', data: null })
    await expect(session.getProject()).resolves.toBeNull()
    expect(fixtures.request).toHaveBeenCalledWith('game-ai-editor-center/api/editor-project/get', { canvasId: '17', nodeId: 'desk' },
      expect.objectContaining({ headers: { 'x-canvas-actor': '42', 'x-canvas-environment': 'test' } }))
  })

  it('does not treat a malformed project response as an empty timeline', async () => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    fixtures.request.mockResolvedValue({ code: 'SUCCESS' })
    await expect(session.getProject()).rejects.toThrow('剪辑工程响应无效')
  })

  it('round-trips absent OpenCut canvas sizes through autosave and reload', async () => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    const sizes = { originalCanvasSize: null, lastCustomCanvasSize: null }
    const scene = { settings: { canvasSize: { width: 1280, height: 720 } } }
    const server = { canvasId: '17', nodeId: 'desk', document: { opencutSerialized: scene }, mediaRefs: [] }
    const document = { opencutSerialized: { settings: { ...scene.settings, ...sizes } } }
    fixtures.request.mockResolvedValue({ code: 'SUCCESS', data: server })
    await expect(session.saveProject({ document: document as never, mediaRefs: [] })).resolves.toMatchObject({ document })
    await expect((await personalVideoSession('desk', [])).getProject()).resolves.toMatchObject({ document })
    expect(fixtures.request).toHaveBeenCalledTimes(2)
  })

  it('reopens both video tracks and their media after autosave omits an unset custom size', async () => {
    fixtures.node.type = 'videoEditorTool'
    const scope = { canvasId: '17', nodeId: 'desk' }
    const open = async () => createVideoEditorBridge(await personalVideoSession(scope.nodeId, []), () => true)
    const bridge = await open()
    fixtures.request.mockResolvedValueOnce({ code: 'SUCCESS', data: null })
    await bridge.getProject(scope)
    const mediaRefs = ['main', 'overlay'].map(id => ({ id, mediaType: 'video' as const, url: 'https://example.test/' + id + '.mp4' }))
    const track = (id: string) => ({ id, elements: [{ type: 'video', mediaId: id, duration: 5000 }] })
    const scenes = [{ id: 'scene', name: 'Scene', tracks: { main: track('main'), overlay: [track('overlay')], audio: [] } }]
    const settings = { canvasSize: { width: 1280, height: 720 }, originalCanvasSize: { width: 1920, height: 1080 } }
    const stored = { schemaVersion: 1, metadata: { name: 'Two tracks' }, settings: { fps: 24, canvasWidth: 1280, canvasHeight: 720 },
      currentSceneId: 'scene', clips: [], scenes, opencutSerialized: { settings, scenes } }
    const document = { ...stored, opencutSerialized: { settings: { ...settings, lastCustomCanvasSize: null }, scenes } }
    const time = '2026-12-30T03:00:00Z'
    fixtures.request.mockResolvedValue({ code: 'SUCCESS', data: { ...scope, createdAt: time, updatedAt: time, document: stored, mediaRefs } })
    await expect(bridge.saveProject({ ...scope, document, mediaRefs })).resolves.toMatchObject({ document, mediaRefs })
    await expect((await open()).getProject(scope)).resolves.toMatchObject({ document, mediaRefs })
  })

  it('rejects a different saved timeline and a different node during reconciliation', async () => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    const input = { document: { clips: ['edit'] } as never, mediaRefs: [] }
    fixtures.request.mockResolvedValueOnce({ code: 'SUCCESS', data: { canvasId: '17', nodeId: 'desk', document: { clips: [] }, mediaRefs: [] } })
    await expect(session.saveProject(input)).rejects.toThrow('保存结果无效')
    fixtures.request.mockResolvedValueOnce({ code: 'SUCCESS', data: { ...input, canvasId: '17', nodeId: 'other' } })
    await expect(session.getProject()).rejects.toThrow('响应无效')
    fixtures.request.mockResolvedValueOnce({ code: 'SUCCESS', data: null })
    await expect(session.getProject()).rejects.toThrow('保存结果未确认')
  })

  it('requires a confirmed video project save before reopening after a lost response', async () => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    fixtures.request.mockRejectedValueOnce(new Error('connection lost'))
    await expect(session.saveProject({ document: {} as never, mediaRefs: [] })).rejects.toThrow('connection lost')
    const reopened = await personalVideoSession('desk', [])
    fixtures.request.mockResolvedValueOnce({ code: 'SUCCESS', data: null })
    await expect(reopened.getProject()).rejects.toThrow('保存结果未确认')
  })

  it('publishes a personal video export only after upload and material registration', async () => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    const url = await session.upload(new File(['video'], 'clip.mp4', { type: 'video/mp4' }))
    fixtures.request.mockResolvedValue({ code: 'SUCCESS', data: true })
    await session.attachExport({ url, mediaType: 'video' })
    expect(fixtures.request).toHaveBeenCalledWith('game-ai-editor-center/upload/asset', expect.objectContaining({ shared: false, canvasId: '17', localToolKey: 'videoEditorTool' }),
      expect.objectContaining({ headers: { 'x-canvas-actor': '42', 'x-canvas-environment': 'test' } }))
    const state = fixtures.binding.store.getState()
    expect(state.nodes).toHaveLength(2)
    expect(state.nodes[1].data).toMatchObject({ taskInfo: { status: 'success' }, product: [{ value: state.nodes[1].data.value }] })
    expect(state.nodes.find((node: Node) => node.id === 'desk').data.value).toBe(url)
    expect(state.edges).toEqual([expect.objectContaining({ source: 'desk', target: state.nodes[1].id })])
  })

  it.each([false, null, undefined, { assetId: '44', fileUrl: 'https://example.test/other' }])('keeps an unconfirmed registration off the personal canvas (%j)', async (data) => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    const url = await session.upload(new File(['clip'], 'clip.mp4', { type: 'video/mp4' }))
    fixtures.request.mockResolvedValue({ code: 'SUCCESS', data })
    await expect(session.attachExport({ url, mediaType: 'video' })).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
    expect(fixtures.partial).not.toHaveBeenCalled()
  })

  it.each(['image', 'video'] as const)('publishes a personal director %s and saves its scene together', async (kind) => {
    const session = await personalDirectorSession('desk')
    const project = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: null }
    fixtures.request.mockResolvedValue({ code: 'SUCCESS', data: true })
    await session.export({ file: new File(['rendered'], kind === 'image' ? 'frame.png' : 'clip.mp4', { type: kind === 'image' ? 'image/png' : 'video/mp4' }), kind }, project as never)
    const state = fixtures.binding.store.getState()
    expect(state.nodes).toHaveLength(2)
    expect(state.nodes[1].data).toMatchObject({ taskInfo: { status: 'success' }, product: [{ value: state.nodes[1].data.value }] })
    expect(state.nodes[1].type).toBe(kind)
    expect(state.nodes[0].data.params.directorProject).toEqual(project)
    expect(fixtures.partial).toHaveBeenCalledOnce()
    expect(state.edges).toHaveLength(1)
  })

  it('uploads personal exports using the verified account and personal storage', async () => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    await expect(session.upload(new File(['x'], 'x.mp4', { type: 'video/mp4' }))).resolves.toBe('https://example.test/result.mp4')
    expect(fixtures.upload).toHaveBeenCalledWith(expect.any(File), expect.objectContaining({ actorUserId: '42' }))
    expect(fixtures.upload.mock.calls[0][1]).not.toHaveProperty('canvasId')
    expect(fixtures.request).not.toHaveBeenCalled()
  })
})


it('recovers a confirmed personal project after losing its save response without repeating the PUT', async () => {
  fixtures.node.type = 'videoEditorTool'
  const session = await personalVideoSession('desk', [])
  const content = { document: { name: 'saved timeline' } as never, mediaRefs: [] }
  fixtures.request.mockRejectedValueOnce(new Error('connection lost'))
  await expect(session.saveProject(content)).rejects.toThrow('connection lost')
  fixtures.request.mockResolvedValueOnce({ code: 'SUCCESS', data: { ...content, canvasId: '17', nodeId: 'desk' } })
  await expect(session.saveProject(content)).resolves.toMatchObject(content)
  expect(fixtures.request.mock.calls.map(([path]) => path)).toEqual(['game-ai-editor-center/api/editor-project', 'game-ai-editor-center/api/editor-project/get'])
})


it('keeps newer graph edits while an exported result waits for its final account check', async () => {
  fixtures.node.type = 'videoEditorTool'
  fixtures.node.data.params.keep = 'original'
  const state = fixtures.binding.store.getState()
  state.nodes.push({ id: 'earlier', type: 'video', position: { x: 10, y: 10 }, data: {} })
  state.edges = [{ id: 'old-edge', source: 'desk', target: 'earlier' }]
  const session = await personalVideoSession('desk', [])
  const url = await session.upload(new File(['video'], 'clip.mp4', { type: 'video/mp4' }))
  fixtures.request.mockResolvedValue({ code: 'SUCCESS', data: true })
  const finalCheck = Promise.withResolvers<{ ok: boolean; json(): Promise<{ userId: string; environment: string }> }>()
  const waiting = Promise.withResolvers<void>()
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ userId: '42', environment: 'test' }) })
    .mockImplementationOnce(() => { waiting.resolve(); return finalCheck.promise }))
  const publishing = session.attachExport({ url, mediaType: 'video' })
  await waiting.promise
  const payload = fixtures.payloads[0] as { addNodes: Node[]; allEdges: Edge[] }
  const exported = payload.addNodes[0]
  const exportEdge = payload.allEdges.find(edge => edge.target === exported.id)!
  state.nodes = state.nodes.map((node: Node) => node.id === 'desk' ? { ...node, position: { x: 80, y: 90 },
    data: { ...node.data, title: 'new title', value: 'https://example.test/newer.mp4', params: { keep: 'newer', lastExportAt: 'newer export' } } } : node)
  state.nodes.push({ ...exported, position: { x: 700, y: 800 }, data: { ...exported.data, title: 'renamed result' } })
  state.edges = [{ id: 'later-edge', source: 'desk', target: 'earlier' }, { ...exportEdge, selected: true }]
  state.versionNumber = 3
  finalCheck.resolve({ ok: true, json: async () => ({ userId: '42', environment: 'test' }) })
  await publishing
  expect(state.edges.map((edge: Edge) => edge.id)).toEqual(['later-edge', exportEdge.id])
  expect(state.edges[1].selected).toBe(true)
  expect(state.nodes.filter((node: Node) => node.id === exported.id)).toHaveLength(1)
  expect(state.nodes.find((node: Node) => node.id === exported.id)).toMatchObject({ position: { x: 700, y: 800 }, data: { title: 'renamed result' } })
  expect(state.nodes.find((node: Node) => node.id === 'desk')).toMatchObject({ position: { x: 80, y: 90 },
    data: { title: 'new title', value: 'https://example.test/newer.mp4', params: { keep: 'newer', lastExportAt: 'newer export', lastExportUrl: url } } })
})

it('allows further director edits and an exit save after an export in the same session', async () => {
  const session = await personalDirectorSession('desk')
  const project = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: null }
  fixtures.request.mockResolvedValue({ code: 'SUCCESS', data: true })
  await session.export({ file: new File(['rendered'], 'frame.png', { type: 'image/png' }), kind: 'image' }, project as never)
  const changed = { ...project, document: { ...project.document, content: { ...project.document.content, environment: { backgroundColor: '#abcdef' } } } }
  await expect(session.saveProject(changed as never)).resolves.toBeUndefined()
  await expect(session.saveProject(changed as never)).resolves.toBeUndefined()
  expect(fixtures.binding.store.getState().nodes[0].data.params.directorProject).toEqual(changed)
  expect(fixtures.partial).toHaveBeenCalledTimes(3)
})
