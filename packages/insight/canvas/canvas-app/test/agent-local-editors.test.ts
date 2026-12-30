import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CanvasSnapshot, EditOperation } from '../src/collaboration/protocol'
import type { ToolLease } from '../src/collaboration/specialty'
import type { DirectorDeskProject } from '../src/collaboration/directorDesk/types'
import { CanvasAgentError } from '../../src/shared/canvas-agent-protocol'
import { toUploadError } from '../../src/shared/upload/errors'
import { createTestLockManager } from './lock-manager-fixture'

const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  register: vi.fn(),
  dimensions: vi.fn(),
  videoPlan: vi.fn(),
  directorPlan: vi.fn(),
}))
vi.mock('@/services/upload/uploadFile', () => ({ uploadFile: mocks.upload }))
vi.mock('../src/collaboration/uploads', () => ({ registerMaterial: mocks.register }))
vi.mock('@/components/canvasFlow/utils/mediaDimensionLoader', () => ({ loadIntrinsicMediaDimensions: mocks.dimensions }))
vi.mock('@/components/canvasFlow/utils/mediaDimensions', () => ({
  getMediaDimensionPolicy: () => ({}), resolveMediaNodeDimensions: () => ({ width: 100, height: 80 }),
}))
vi.mock('../src/collaboration/videoEditor/output', () => ({
  videoEditorInputs: () => [],
  planVideoEditorOutput: mocks.videoPlan,
}))
vi.mock('../src/collaboration/directorDesk/operations', () => ({
  planDirectorProject: () => [], planDirectorExport: mocks.directorPlan,
}))
import { createDirectorSession, createVideoEditorSession } from '../src/collaboration/localEditors'
import { CollaborationError } from '../src/collaboration/protocol'

let state: CanvasSnapshot
let lease: ToolLease
const file = () => new File(['original media'], 'movie.mp4', { type: 'video/mp4' })
const png = () => new File(['original image'], 'frame.png', { type: 'image/png' })
const project = { document: { type: 'director', content: { nodes: [], version: 1, environment: {} } }, curves: null } as DirectorDeskProject
const error = () => new CollaborationError('VERSION_CONFLICT', '未提交')
const receipt = 'a'.repeat(43)
let storage: Storage

beforeEach(() => {
  vi.resetAllMocks()
  const values = new Map<string, string>()
  storage = { get length() { return values.size }, clear: () => values.clear(), getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key)
    },
    setItem: (key, value) => {
      values.set(key, value)
    } }
  vi.stubGlobal('window', { localStorage: storage })
  vi.stubGlobal('navigator', { locks: createTestLockManager() })
  state = { canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: '', collaborationMode: 'COLLAB',
    collaborationVersion: '8', writeProtocol: 'COLLAB', permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: { nodes: [{ id: 'tool', type: 'directorDeskTool', position: { x: 0, y: 0 }, data: {} }], edges: [] },
    nodeRevisions: { tool: '2' }, edgeRevisions: {} }
  lease = { id: 'tool', session: { sessionId: 's', sessionEpoch: '1', connectionId: 'c' },
    project: { read: vi.fn(), write: vi.fn() }, snapshot: () => state,
    catalog: () => ({ modelsMap: {}, modelNodePermission: null }), assertActive: vi.fn(), assertExport: vi.fn(),
    subscribe: () => () => {}, commit: vi.fn(async (_operations: EditOperation[]) => {}), execute: vi.fn(), reportError: vi.fn() }
  mocks.upload.mockResolvedValue({ url: 'https://example.test/result' })
  mocks.register.mockResolvedValue({ assetId: '11', fileUrl: 'https://example.test/result', localExportReceipt: receipt })
  mocks.dimensions.mockResolvedValue({ width: 100, height: 80 })
  mocks.videoPlan.mockReturnValue([])
  mocks.directorPlan.mockReturnValue([])
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:test' }
    static revokeObjectURL() {}
  })
})
afterEach(() => vi.unstubAllGlobals())

it('retries a rejected video result without another upload or registration and allows a new successful export', async () => {
  const editor = createVideoEditorSession(lease)
  const url = await editor.upload(file())
  vi.mocked(lease.commit).mockRejectedValueOnce(error())
  await expect(editor.attachExport({ url, mediaType: 'video' })).rejects.toThrow('未提交')
  expect(await editor.upload(file())).toBe(url)
  await editor.attachExport({ url, mediaType: 'video' })
  expect(mocks.upload).toHaveBeenCalledTimes(1)
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(mocks.videoPlan).toHaveBeenCalledTimes(2)
  expect(mocks.videoPlan.mock.calls[1].slice(4)).toEqual(mocks.videoPlan.mock.calls[0].slice(4))
  await editor.upload(file())
  await editor.attachExport({ url, mediaType: 'video' })
  expect(mocks.upload).toHaveBeenCalledTimes(2)
  expect(mocks.register).toHaveBeenCalledTimes(2)
  expect(mocks.videoPlan.mock.calls[2][4]).not.toEqual(mocks.videoPlan.mock.calls[0][4])
})

it('rejects unsupported or damaged director curves before opening and before export', async () => {
  const curves = [
    { version: 2, encoding: 'compact-v2', fcurves: [{ keyframes: [1] }] },
    { version: 1, encoding: 'compact-v1', fcurves: [{ id: '1', t: 'a', p: 'position', k: null }] },
    { version: 1, encoding: 'compact-v1', fcurves: [], future: { keyframes: [1] } },
    { version: 1, encoding: 'compact-v1', fcurves: [], userKeys: { node: { unknown: [{ frame: 1 }] } } },
  ]
  for (const value of curves) {
    state.graph.nodes[0].data.params = { directorProject: { ...project, curves: value } }
    expect(() => createDirectorSession(lease)).toThrow('不受支持或已损坏')
  }
  state.graph.nodes[0].data.params = {}
  const editor = createDirectorSession(lease)
  await expect(editor.export({ file: png(), kind: 'image' }, { ...project, curves: curves[0] })).rejects.toThrow('不受支持或已损坏')
  expect(mocks.upload).not.toHaveBeenCalled()
  expect(lease.commit).not.toHaveBeenCalled()
})

it('accepts supported compact curves and their editable keyframe overlay', () => {
  state.graph.nodes[0].data.params = { directorProject: { ...project, curves: {
    version: 1, encoding: 'compact-v1', fcurves: [{ id: 'curve', t: ['node', 'n'], p: 'position', i: 0, k: [[1, 2, 'linear', 'key']] }],
    userKeys: { n: { position: [{ id: 'key', frame: 1, value: [1, 2, 3], interpolation: 'linear' }] } },
  } } }
  expect(createDirectorSession(lease).initialProject).toEqual(state.graph.nodes[0].data.params.directorProject)
})

it('coalesces concurrent video retries into one upload, registration and commit', async () => {
  const editor = createVideoEditorSession(lease)
  const pending = Promise.withResolvers<{ url: string }>()
  mocks.upload.mockReturnValueOnce(pending.promise)
  const first = editor.upload(file()), second = editor.upload(file())
  await vi.waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1))
  pending.resolve({ url: 'https://example.test/result' })
  const [url, next] = await Promise.all([first, second])
  await Promise.all([editor.attachExport({ url, mediaType: 'video' }), editor.attachExport({ url: next, mediaType: 'video' })])
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(lease.commit).toHaveBeenCalledTimes(1)
})

it.each(['video', 'director'])('blocks a repeated %s upload after reopening until the user clears the checked marker', async (kind) => {
  const run = async () => {
    if (kind === 'video') {
      const editor = createVideoEditorSession(lease)
      const url = await editor.upload(file())
      await editor.attachExport({ url, mediaType: 'video' })
    } else await createDirectorSession(lease).export({ file: png(), kind: 'image' }, project)
  }
  mocks.upload.mockRejectedValueOnce(new TypeError('network'))
  await expect(run()).rejects.toThrow('network')
  const reopened = kind === 'video' ? createVideoEditorSession(lease) : createDirectorSession(lease)
  expect(reopened.exportRecovery?.pending).toBe(true)
  const stored = [...Array(storage.length)].map((_, index) => storage.getItem(storage.key(index)!)).join('')
  expect(stored).not.toContain('https://')
  expect(stored).not.toContain(receipt)
  await expect(run()).rejects.toMatchObject({ code: 'COMMAND_RESULT_UNKNOWN' })
  expect(mocks.upload).toHaveBeenCalledTimes(1)
  await reopened.exportRecovery?.discard()
  await run()
  expect(mocks.upload).toHaveBeenCalledTimes(2)
})

it('clears a reopened marker when its exact result and edge are already visible', async () => {
  const editor = createVideoEditorSession(lease)
  const url = await editor.upload(file())
  vi.mocked(lease.commit).mockRejectedValueOnce(new CanvasAgentError('SUBMISSION_UNKNOWN', '等待确认'))
  await expect(editor.attachExport({ url, mediaType: 'video' })).rejects.toThrow()
  const ids = mocks.videoPlan.mock.calls[0][4]
  state.graph.nodes.push({ id: ids.node, type: 'video', position: { x: 0, y: 0 }, data: { value: url } })
  state.graph.nodes[0].data.value = url
  state.graph.edges.push({ id: ids.edge, source: 'tool', target: ids.node, sourceHandle: 'video_source', targetHandle: 'video_target' })
  expect(createVideoEditorSession(lease).exportRecovery?.pending).toBe(false)
  expect(storage.length).toBe(0)
})

it('requires cross-window locking before uploading an editor export', async () => {
  vi.stubGlobal('navigator', {})
  await expect(createVideoEditorSession(lease).upload(file())).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  await expect(createDirectorSession(lease).export({ file: png(), kind: 'image' }, project)).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  expect(mocks.upload).not.toHaveBeenCalled()
})

it('coalesces simultaneous director exports of the same file', async () => {
  const editor = createDirectorSession(lease)
  await Promise.all([editor.export({ file: png(), kind: 'image' }, project), editor.export({ file: png(), kind: 'image' }, project)])
  expect(mocks.upload).toHaveBeenCalledTimes(1)
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(lease.commit).toHaveBeenCalledTimes(1)
})

it('coalesces simultaneous video exports through the full upload and commit flow', async () => {
  const editor = createVideoEditorSession(lease)
  const run = async () => { const url = await editor.upload(file()); await editor.attachExport({ url, mediaType: 'video' }) }
  await Promise.all([run(), run()])
  expect(mocks.upload).toHaveBeenCalledTimes(1)
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(lease.commit).toHaveBeenCalledTimes(1)
})

it('waits for a later overlapping file hash before retiring a successful export', async () => {
  const editor = createVideoEditorSession(lease)
  const commit = Promise.withResolvers<void>()
  vi.mocked(lease.commit).mockReturnValueOnce(commit.promise)
  const run = async (input: File) => {
    const url = await editor.upload(input)
    await editor.attachExport({ url, mediaType: 'video' })
  }
  const first = run(file())
  await vi.waitFor(() => expect(lease.commit).toHaveBeenCalledTimes(1))
  const delayed = Promise.withResolvers<ArrayBuffer>()
  const secondFile = file()
  Object.defineProperty(secondFile, 'arrayBuffer', { value: () => delayed.promise })
  const second = run(secondFile)
  commit.resolve()
  delayed.resolve(await file().arrayBuffer())
  await Promise.all([first, second])
  expect(mocks.upload).toHaveBeenCalledTimes(1)
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(lease.commit).toHaveBeenCalledTimes(1)
})

it('joins a later director export whose file hash overlaps a successful commit', async () => {
  const editor = createDirectorSession(lease)
  const commit = Promise.withResolvers<void>()
  vi.mocked(lease.commit).mockReturnValueOnce(commit.promise)
  const first = editor.export({ file: png(), kind: 'image' }, project)
  await vi.waitFor(() => expect(lease.commit).toHaveBeenCalledTimes(1))
  const delayed = Promise.withResolvers<ArrayBuffer>()
  const secondFile = png()
  Object.defineProperty(secondFile, 'arrayBuffer', { value: () => delayed.promise })
  const second = editor.export({ file: secondFile, kind: 'image' }, project)
  commit.resolve()
  delayed.resolve(await png().arrayBuffer())
  await Promise.all([first, second])
  expect(mocks.upload).toHaveBeenCalledTimes(1)
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(lease.commit).toHaveBeenCalledTimes(1)
})

it('does not repeat asset registration after its result is unknown', async () => {
  const editor = createVideoEditorSession(lease)
  const url = await editor.upload(file())
  mocks.register.mockRejectedValueOnce(new TypeError('network'))
  await expect(editor.attachExport({ url, mediaType: 'video' })).rejects.toThrow('network')
  await expect(editor.attachExport({ url, mediaType: 'video' })).rejects.toMatchObject({ code: 'ASSET_RESULT_UNKNOWN' })
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(lease.commit).not.toHaveBeenCalled()
})

it('retains a successful registration when export permission changes before commit', async () => {
  const editor = createVideoEditorSession(lease)
  const url = await editor.upload(file())
  let permitted = true
  vi.mocked(lease.assertExport).mockImplementation(() => { if (!permitted) throw new CollaborationError('FORBIDDEN', '权限已变化') })
  mocks.register.mockImplementationOnce(async () => { permitted = false; return { assetId: '11', fileUrl: url } })
  await expect(editor.attachExport({ url, mediaType: 'video' })).rejects.toThrow('权限已变化')
  expect(lease.commit).not.toHaveBeenCalled()
  permitted = true
  await editor.attachExport({ url, mediaType: 'video' })
  expect(mocks.upload).toHaveBeenCalledTimes(1)
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(lease.commit).toHaveBeenCalledTimes(1)
})

it('allows retry when graph planning fails before the command is sent', async () => {
  const editor = createVideoEditorSession(lease)
  const url = await editor.upload(file())
  mocks.videoPlan.mockImplementationOnce(() => { throw new Error('布局失败') })
  await expect(editor.attachExport({ url, mediaType: 'video' })).rejects.toThrow('布局失败')
  await editor.attachExport({ url, mediaType: 'video' })
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(lease.commit).toHaveBeenCalledTimes(1)
})

it('allows retry after the SDK rejects the file before dispatch', async () => {
  const cause = new TypeError('Must provide Buffer/Blob/File for put.')
  const failure = toUploadError(cause)
  expect(failure).toMatchObject({ code: 'INVALID_FILE', cause })
  mocks.upload.mockRejectedValueOnce(failure)
  const editor = createDirectorSession(lease)
  await expect(editor.export({ file: png(), kind: 'image' }, project)).rejects.toBe(failure)
  expect(editor.exportRecovery?.pending).toBe(false)
  await expect(editor.export({ file: png(), kind: 'image' }, project)).resolves.toBeUndefined()
  expect(mocks.upload).toHaveBeenCalledTimes(2)
})

it.each([['Failed to fetch', 'NETWORK_ERROR'], ['unexpected SDK failure', 'UPLOAD_FAILED']])('retains upload uncertainty for %s', async (message, code) => {
  const failure = toUploadError(new TypeError(message))
  expect(failure.code).toBe(code)
  mocks.upload.mockRejectedValueOnce(failure)
  const editor = createVideoEditorSession(lease)
  await expect(editor.upload(file())).rejects.toBe(failure)
  await expect(editor.upload(file())).rejects.toMatchObject({ code: 'UPLOAD_RESULT_UNKNOWN' })
  expect(mocks.upload).toHaveBeenCalledTimes(1)
})

it('does not repeat an upload whose result is unknown', async () => {
  const editor = createVideoEditorSession(lease)
  mocks.upload.mockRejectedValueOnce(new TypeError('network'))
  await expect(editor.upload(file())).rejects.toThrow('network')
  await expect(editor.upload(file())).rejects.toMatchObject({ code: 'UPLOAD_RESULT_UNKNOWN' })
  expect(mocks.upload).toHaveBeenCalledTimes(1)
})

it('retries a rejected director result using the same uploaded asset, receipt, result ID and time', async () => {
  const editor = createDirectorSession(lease)
  vi.mocked(lease.commit).mockRejectedValueOnce(error())
  await expect(editor.export({ file: png(), kind: 'image' }, project)).rejects.toThrow('未提交')
  await editor.export({ file: png(), kind: 'image' }, project)
  expect(mocks.upload).toHaveBeenCalledTimes(1)
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(mocks.dimensions).toHaveBeenCalledTimes(1)
  expect(mocks.directorPlan.mock.calls[1][2]).toEqual(mocks.directorPlan.mock.calls[0][2])
  expect(mocks.directorPlan.mock.calls[0][2]).toMatchObject({ localExportReceipt: receipt, kind: 'image' })
})

it('reconciles an unknown video commit only when the exact result and connection appear', async () => {
  const editor = createVideoEditorSession(lease)
  const url = await editor.upload(file())
  vi.mocked(lease.commit).mockRejectedValueOnce(new CanvasAgentError('SUBMISSION_UNKNOWN', '等待确认'))
  await expect(editor.attachExport({ url, mediaType: 'video' })).rejects.toThrow('等待确认')
  await expect(editor.attachExport({ url, mediaType: 'video' })).rejects.toMatchObject({ code: 'COMMAND_RESULT_UNKNOWN' })
  const ids = mocks.videoPlan.mock.calls[0][4]
  state.graph.nodes.push({ id: ids.node, type: 'video', position: { x: 0, y: 0 }, data: { value: url } })
  state.graph.nodes[0].data.value = url
  state.graph.edges.push({ id: ids.edge, source: 'tool', target: ids.node, sourceHandle: 'video_source', targetHandle: 'video_target' })
  await editor.attachExport({ url, mediaType: 'video' })
  expect(lease.commit).toHaveBeenCalledTimes(1)
  expect(mocks.register).toHaveBeenCalledTimes(1)
})


it.each(['video', 'director'] as const)('allows a %s export to retry after credentials were rejected before file upload', async (kind) => {
  const { UploadError } = await import('../../src/shared/upload/errors')
  mocks.upload.mockRejectedValueOnce(new UploadError('STS_REQUEST_FAILED', '凭证请求失败'))
  if (kind === 'video') {
    const editor = createVideoEditorSession(lease)
    await expect(editor.upload(file())).rejects.toThrow('凭证请求失败')
    await expect(editor.upload(file())).resolves.toBe('https://example.test/result')
  } else {
    const editor = createDirectorSession(lease)
    await expect(editor.export({ file: png(), kind: 'image' }, project)).rejects.toThrow('凭证请求失败')
    await expect(editor.export({ file: png(), kind: 'image' }, project)).resolves.toBeUndefined()
  }
  expect(mocks.upload).toHaveBeenCalledTimes(2)
})

it('recovers a lost project save from the authoritative project without sending another write', async () => {
  const editor = createVideoEditorSession(lease)
  const content = { document: {} as never, mediaRefs: [] }
  vi.mocked(lease.project.write).mockRejectedValueOnce(new CollaborationError('TRANSPORT_UNAVAILABLE', '保存回执丢失', {}, true))
  await expect(editor.saveProject(content)).rejects.toThrow('保存回执丢失')
  vi.mocked(lease.project.read).mockResolvedValueOnce({ ...content, canvasId: '1', nodeId: 'tool' })
  await expect(editor.saveProject(content)).resolves.toMatchObject(content)
  expect(lease.project.write).toHaveBeenCalledOnce()
})
