// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CanvasSnapshot } from '../src/collaboration/protocol'
import type { ToolLease } from '../src/collaboration/specialty'

const f = vi.hoisted(() => ({ upload: vi.fn(), register: vi.fn(), validate: vi.fn(), dimensions: vi.fn() }))
vi.mock('@/services/upload/uploadFile', () => ({ uploadFile: f.upload }))
vi.mock('../src/collaboration/uploads', () => ({ registerMaterial: f.register, validateCanvasMedia: f.validate }))
vi.mock('@/components/canvasFlow/utils/mediaDimensionLoader', () => ({ loadIntrinsicMediaDimensions: f.dimensions }))
import { createLocalToolExport, localEditorImageInputs, planLocalToolExport } from '../src/collaboration/localToolExport'
import { CollaborationError } from '../src/collaboration/protocol'

const snapshot = (type = 'imageEditorTool'): CanvasSnapshot => ({ canvasId: '8', actorUserId: '9', ownerUserId: '9', isOwner: true,
  name: '', collaborationMode: 'COLLAB', writeProtocol: 'COLLAB', collaborationVersion: '3', permissions: { canRead: true, canEdit: true, canExecute: true },
  graph: { nodes: [
    { id: 'group', type: 'group', position: { x: 100, y: 20 }, data: {} },
    { id: 'tool', type, position: { x: 5, y: 6 }, width: 250, parentId: 'group', data: { title: '工具', params: { future: true } } },
    { id: 'image', type: 'image', position: { x: 0, y: 0 }, data: { value: 'https://assets.test/old.png' } },
    { id: 'director', type: 'directorDeskTool', position: { x: 0, y: 0 }, data: { value: 'https://assets.test/desk.png', params: { lastExportMediaType: 'image' } } },
  ], edges: [
    { id: 'one', source: 'image', target: 'tool', sourceHandle: 'image_source' },
    { id: 'two', source: 'image', target: 'tool', sourceHandle: 'image_source' },
    { id: 'desk', source: 'director', target: 'tool', sourceHandle: 'image_source' },
  ], virtualNodes: [{ id: 'virtual', type: 'image', position: { x: 0, y: 0 }, data: { value: 'https://assets.test/virtual.png' } }],
  virtualEdges: [{ id: 'virtual-edge', source: 'virtual', target: 'tool', sourceHandle: 'image_source' }] },
  nodeRevisions: { tool: '7', image: '2', director: '4', group: '1' }, edgeRevisions: { one: '2', two: '3', desk: '4', 'virtual-edge': '1' } })
const catalog = { modelsMap: {}, modelNodePermission: null }
let state: CanvasSnapshot
let active: boolean
let notify: () => void
let commit: ReturnType<typeof vi.fn>
let record: ReturnType<typeof vi.fn>
const lease = (): ToolLease => ({ id: 'tool', environment: 'test', session: { sessionId: 's', sessionEpoch: '1', connectionId: 'c' },
  project: { read: vi.fn(), write: vi.fn() }, snapshot: () => state, catalog: () => catalog,
  assertActive() { if (!active) throw Error('stale') }, assertExport() { if (!active) throw Error('stale') },
  subscribe(listener) { notify = listener; return () => {} }, recordActivity: record, commit, execute: vi.fn(), reportError: vi.fn() })
const png = () => new File(['image'], 'output.png', { type: 'image/png' })
beforeEach(() => {
  window.localStorage.clear()
  state = snapshot(); active = true; notify = () => {}; commit = vi.fn(async () => {}); record = vi.fn()
  vi.stubGlobal('crypto', webcrypto)
  vi.clearAllMocks(); f.upload.mockResolvedValue({ url: 'https://assets.test/result.png' }); f.register.mockResolvedValue({ assetId: '1', fileUrl: 'https://assets.test/result.png' })
  f.validate.mockResolvedValue(undefined); f.dimensions.mockResolvedValue(null)
})

it.each(['imageEditorTool', 'poseTool', 'audioClipTool'])('resumes a registered %s output after reopening without another upload', async (type) => {
  state = snapshot(type)
  const file = type === 'audioClipTool' ? new File(['audio'], 'cut.wav', { type: 'audio/wav' }) : png()
  commit.mockRejectedValueOnce(new CollaborationError('VERSION_CONFLICT', '未提交'))
  await expect(createLocalToolExport(lease(), '9').save(file)).rejects.toThrow()
  await expect(createLocalToolExport(lease(), '9').save(file)).resolves.toBe('https://assets.test/result.png')
  expect(f.upload).toHaveBeenCalledTimes(1)
  expect(f.register).toHaveBeenCalledTimes(1)
  expect(commit).toHaveBeenCalledTimes(2)
  expect(commit.mock.calls[0][0][0].nodeId).toBe(commit.mock.calls[1][0][0].nodeId)
})

it('does not retry an uncertain upload or commit after reopening', async () => {
  f.upload.mockRejectedValueOnce(new Error('network'))
  await expect(createLocalToolExport(lease(), '9').save(png())).rejects.toThrow()
  await expect(createLocalToolExport(lease(), '9').save(png())).rejects.toThrow()
  expect(f.upload).toHaveBeenCalledTimes(1)
  expect(f.register).not.toHaveBeenCalled()
  window.localStorage.clear()
  commit.mockRejectedValueOnce(new Error('network'))
  await expect(createLocalToolExport(lease(), '9').save(png())).rejects.toThrow()
  await expect(createLocalToolExport(lease(), '9').save(png())).rejects.toThrow()
  expect(commit).toHaveBeenCalledTimes(1)
})

it('rejects export before uploading when cross-window locking is unavailable', async () => {
  vi.stubGlobal('navigator', {})
  await expect(createLocalToolExport(lease(), '9').save(png())).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  expect(f.upload).not.toHaveBeenCalled()
})

it('refuses recovery after the input or exported file changes', async () => {
  commit.mockRejectedValueOnce(new CollaborationError('VERSION_CONFLICT', '未提交'))
  await expect(createLocalToolExport(lease(), '9').save(png())).rejects.toThrow()
  await expect(createLocalToolExport(lease(), '9').save(new File(['other'], 'output.png', { type: 'image/png' }))).rejects.toThrow()
  state.graph.nodes[2].data.value = 'https://assets.test/changed.png'
  await expect(createLocalToolExport(lease(), '9').save(png())).rejects.toThrow()
  expect(f.upload).toHaveBeenCalledTimes(1)
  expect(commit).toHaveBeenCalledTimes(1)
})
afterEach(() => vi.unstubAllGlobals())

it('pins real image edges and current director image output once, excluding virtual and legacy inputs', () => {
  expect(localEditorImageInputs(state, 'tool')).toEqual([
    { edgeId: 'one', edgeRevision: '2', sourceNodeId: 'image', url: 'https://assets.test/old.png' },
    { edgeId: 'desk', edgeRevision: '4', sourceNodeId: 'director', url: 'https://assets.test/desk.png' },
  ])
  state.graph.edges[2].id = 'director-export-legacy'
  expect(localEditorImageInputs(state, 'tool')).toHaveLength(1)
})

it.each(['imageEditorTool', 'poseTool', 'audioClipTool'])('plans and publishes %s output with the source update and connection together', async (type) => {
  state = snapshot(type)
  const kind = type === 'audioClipTool' ? 'audio' : 'image'
  const url = kind === 'audio' ? 'https://assets.test/result.wav' : 'https://assets.test/result.png'
  f.upload.mockResolvedValue({ url }); f.register.mockResolvedValue({ assetId: '1', fileUrl: url })
  const output = createLocalToolExport(lease(), '9')
  expect(output.images).toEqual(['https://assets.test/old.png', 'https://assets.test/desk.png'])
  const file = kind === 'audio' ? new File(['audio'], 'cut.wav', { type: 'audio/wav' }) : png()
  expect(await output.save(file)).toBe(url)
  expect(f.validate).toHaveBeenCalledWith(kind, file)
  expect(f.register).toHaveBeenCalledWith('8', '9', expect.any(String), kind, { url }, expect.any(Function), expect.any(AbortSignal), type)
  expect(commit).toHaveBeenCalledOnce()
  const operations = commit.mock.calls[0][0]
  expect(operations).toMatchObject([
    { type: 'createNode', nodeType: kind, position: { x: 805, y: 26 }, data: { type: 'tool', value: url } },
    { type: 'createEdge', sourceNodeId: 'tool', targetNodeId: operations[0].nodeId, sourceHandle: kind + '_source', targetHandle: kind + '_target' },
    { type: 'patchNode', nodeId: 'tool', nodeRevision: '7', patch: { data: { value: url } } },
  ])
  if (type === 'imageEditorTool') expect(operations[2].editorImageInputs).toEqual(localEditorImageInputs(snapshot(), 'tool'))
  else expect(operations[2]).not.toHaveProperty('editorImageInputs')
  expect(output.isCurrent()).toBe(false)
  await expect(output.save(file)).rejects.toThrow('导出已完成')
})

it('rejects an account mismatch and an unsupported or protected tool before upload', () => {
  expect(() => createLocalToolExport(lease(), '10')).toThrow()
  state = snapshot('videoEditorTool'); expect(() => createLocalToolExport(lease(), '9')).toThrow()
  state = snapshot(); state.graph.nodes[1].editable = false; expect(() => createLocalToolExport(lease(), '9')).toThrow()
  expect(f.upload).not.toHaveBeenCalled()
})

it('aborts an in-flight upload when the original lease or inputs change, and refuses blind retries', async () => {
  f.upload.mockImplementation(async (_file, { signal }) => { active = false; notify(); expect(signal.aborted).toBe(true); return { url: 'https://assets.test/result.png' } })
  const output = createLocalToolExport(lease(), '9')
  await expect(output.save(png())).rejects.toMatchObject({ code: 'COMMAND_RESULT_UNKNOWN' })
  expect(f.register).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled()
  active = true
  await expect(output.save(png())).rejects.toMatchObject({ code: 'COMMAND_RESULT_UNKNOWN' })
  expect(f.upload).toHaveBeenCalledTimes(1)
})

it('blocks concurrent exports and does not retry an unknown command outcome', async () => {
  let release: ((value: { url: string }) => void) | undefined
  f.upload.mockImplementation(() => new Promise((resolve) => { release = resolve }))
  commit.mockRejectedValue(new Error('network lost'))
  const output = createLocalToolExport(lease(), '9')
  const first = output.save(png())
  await vi.waitFor(() => expect(release).toBeDefined())
  await expect(output.save(png())).rejects.toMatchObject({ code: 'NODE_BUSY' })
  release!({ url: 'https://assets.test/result.png' })
  await expect(first).rejects.toMatchObject({ code: 'COMMAND_RESULT_UNKNOWN' })
  await expect(output.save(png())).rejects.toMatchObject({ code: 'COMMAND_RESULT_UNKNOWN' })
  expect(commit).toHaveBeenCalledOnce(); expect(f.register).toHaveBeenCalledOnce()
})

it('rejects duplicate result identifiers and oversized input pin lists', () => {
  expect(() => planLocalToolExport(state, 'tool', 'https://assets.test/x.png', catalog, { node: 'image', edge: 'new' }, [])).toThrow()
  expect(() => planLocalToolExport(state, 'tool', 'https://assets.test/x.png', catalog, { node: 'new', edge: 'one' }, [])).toThrow()
  expect(() => planLocalToolExport(state, 'tool', 'https://assets.test/x.png', catalog, { node: 'new', edge: 'new-edge' }, Array(65).fill({}))).toThrow()
})

it('plans a video clip output and video connection without altering input data', () => {
  state = snapshot('videoClipTool')
  const operations = planLocalToolExport(state, 'tool', 'https://assets.test/cut.mp4', catalog, { node: 'output', edge: 'cut-edge' }, [])
  expect(operations).toMatchObject([
    { type: 'createNode', nodeType: 'video', data: { value: 'https://assets.test/cut.mp4' } },
    { type: 'createEdge', sourceNodeId: 'tool', targetNodeId: 'output', sourceHandle: 'video_source', targetHandle: 'video_target' },
    { type: 'patchNode', nodeId: 'tool', nodeRevision: '7', patch: { data: { value: 'https://assets.test/cut.mp4' } } },
  ])
})

it('creates a storyboard grid as one connected image without changing the source table', async () => {
  state = snapshot('storyboardTool')
  state.graph.nodes[1].data.table = { columns: [], rowsHeight: [], data: [] }
  const url = 'https://assets.test/result.png'
  f.upload.mockResolvedValue({ url }); f.register.mockResolvedValue({ assetId: '1', fileUrl: url })
  const result = createLocalToolExport(lease(), '9')
  expect(await result.save(png())).toBe(url)
  expect(f.register).toHaveBeenCalledWith('8', '9', expect.any(String), 'image', { url }, expect.any(Function), expect.any(AbortSignal), 'storyboardTool')
  expect(commit).toHaveBeenCalledOnce()
  const operations = commit.mock.calls[0][0]
  expect(operations).toMatchObject([
    { type: 'createNode', nodeType: 'image', data: { type: 'tool', value: url } },
    { type: 'createEdge', sourceNodeId: 'tool', sourceHandle: 'image_source', targetHandle: 'image_target' },
    { type: 'patchNode', nodeId: 'tool', nodeRevision: '7', patch: {} },
  ])
})

it('does not upload a new storyboard grid when resuming a registered result', async () => {
  state = snapshot('storyboardTool')
  state.graph.nodes[1].data.table = { columns: [], rowsHeight: [], data: [] }
  commit.mockRejectedValueOnce(new CollaborationError('VERSION_CONFLICT', '未提交'))
  await expect(createLocalToolExport(lease(), '9').save(png())).rejects.toThrow()
  await expect(createLocalToolExport(lease(), '9').save(png())).resolves.toBe('https://assets.test/result.png')
  expect(f.upload).toHaveBeenCalledOnce()
  expect(f.register).toHaveBeenCalledOnce()
})
