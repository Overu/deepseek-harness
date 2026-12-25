// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CanvasSnapshot } from '../src/collaboration/protocol'
import type { ToolLease } from '../src/collaboration/specialty'
import { createVideoClipExport } from '../src/collaboration/videoClipRecovery'

const f = vi.hoisted(() => ({ upload: vi.fn(), register: vi.fn(), validate: vi.fn(), commit: vi.fn() }))
vi.mock('@/services/upload/uploadFile', () => ({ uploadFile: f.upload }))
vi.mock('../src/collaboration/uploads', () => ({ registerMaterial: f.register, validateCanvasMedia: f.validate }))
vi.mock('@/components/canvasFlow/utils/mediaDimensionLoader', () => ({ loadIntrinsicMediaDimensions: async () => null }))
const source = 'https://assets.test/source.mp4'
const url = 'https://assets.test/result.mp4'
const file = new File(['clip'], 'cut.mp4', { type: 'video/mp4' })
let state: CanvasSnapshot
let valid: boolean
let notify: () => void
function open(environment = 'test') {
  const lease: ToolLease = { id: 'tool', environment, session: { sessionId: 's', sessionEpoch: '1', connectionId: 'c' },
    project: { read: vi.fn(), write: vi.fn() }, snapshot: () => state, catalog: () => ({ modelsMap: {}, modelNodePermission: null }),
    assertActive: vi.fn(), assertExport() { if (!valid) throw Error('stale') },
    subscribe(listener) {
      notify = listener
      return () => {}
    },
    recordActivity: vi.fn(),
    commit: f.commit,
    execute: vi.fn(),
    reportError: vi.fn(),
  }
  return createVideoClipExport(lease, state.actorUserId, localStorage)
}

beforeEach(() => {
  localStorage.clear()
  valid = true
  state = { canvasId: '8', actorUserId: '9', ownerUserId: '7', isOwner: false, name: '', collaborationMode: 'COLLAB',
    writeProtocol: 'COLLAB', collaborationVersion: '3', permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: { nodes: [
      { id: 'tool', type: 'videoClipTool', position: { x: 5, y: 6 }, data: { params: { videoStartSecond: 1, videoEndSecond: 4 } } },
      { id: 'video', type: 'video', position: { x: 0, y: 0 }, data: { value: source } },
    ], edges: [{ id: 'one', source: 'video', target: 'tool', sourceHandle: 'video_source', targetHandle: 'video_target' }] },
    nodeRevisions: { tool: '7', video: '2' }, edgeRevisions: { one: '2' } }
  vi.stubGlobal('crypto', webcrypto)
  vi.resetAllMocks()
  f.upload.mockResolvedValue({ url })
  f.register.mockResolvedValue({ assetId: '1', fileUrl: url })
})
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

it('keeps the registered video and output ids across restarts, including an unrelated version change', async () => {
  f.commit.mockRejectedValueOnce(Error('offline'))
  const session = open()
  expect(session.matches(source, 1, 4)).toBe(true)
  expect(session.matches(source, 1, 5)).toBe(false)
  await expect(session.save(file)).rejects.toThrow('offline')
  expect(open('other').pending).toBe(false)
  state.actorUserId = '5'
  expect(open().pending).toBe(false)
  state.actorUserId = '9'
  state.collaborationVersion = '8'
  const retry = open()
  expect(retry.pending).toBe(true)
  await expect(retry.resume()).resolves.toBe(url)
  expect(f.upload).toHaveBeenCalledOnce()
  expect(f.register).toHaveBeenCalledOnce()
  expect(f.register).toHaveBeenCalledWith('8', '9', f.commit.mock.calls[0][0][0].nodeId, 'video', { url }, expect.any(Function), expect.any(AbortSignal), 'videoClipTool')
  expect(f.commit.mock.calls[1]).toEqual(f.commit.mock.calls[0])
  expect(f.commit.mock.calls[1][0]).toMatchObject([
    { type: 'createNode', nodeType: 'video', data: { type: 'tool', value: url } },
    { type: 'createEdge', sourceNodeId: 'tool', sourceHandle: 'video_source', targetHandle: 'video_target' },
    { type: 'patchNode', nodeRevision: '7', patch: { data: { value: url } } },
  ])
  expect(open().pending).toBe(false)
})

it('reconciles an acknowledged graph without republishing a lost response', async () => {
  f.commit.mockRejectedValueOnce(Error('offline'))
  await expect(open().save(file)).rejects.toThrow('offline')
  const [child, edge] = f.commit.mock.calls[0][0]
  state.graph.nodes.push({ id: child.nodeId, type: 'video', data: child.data, position: child.position })
  await expect(open().resume()).rejects.toThrow('变化')
  state.graph.edges.push({ id: edge.edgeId, source: 'tool', target: child.nodeId, sourceHandle: 'video_source', targetHandle: 'video_target' })
  state.graph.nodes[0].data.value = url
  state.nodeRevisions.tool = '8'
  await expect(open().resume()).resolves.toBe(url)
  expect(f.commit).toHaveBeenCalledOnce()
  expect(open().pending).toBe(false)
})

it.each(['upload', 'register'] as const)('never repeats an uncertain %s and requires explicit discard', async (stage) => {
  f[stage].mockRejectedValueOnce(Error('lost'))
  await expect(open().save(file)).rejects.toThrow('未确认')
  const retry = open()
  await expect(retry.resume()).rejects.toThrow('未确认')
  await expect(open().save(file)).rejects.toThrow()
  expect(f.upload).toHaveBeenCalledOnce()
  expect(f.commit).not.toHaveBeenCalled()
  retry.discard()
  expect(open().pending).toBe(false)
})

it('protects a changed source, a corrupt record and concurrent sessions', async () => {
  f.commit.mockRejectedValueOnce(Error('offline'))
  const first = open().save(file)
  await expect(open().save(file)).rejects.toThrow('变化')
  await expect(first).rejects.toThrow('offline')
  state.nodeRevisions.video = '3'
  await expect(open().resume()).rejects.toThrow('变化')
  const stale = open()
  localStorage.setItem(localStorage.key(0)!, '{')
  expect(() => stale.discard()).toThrow('变化')
  await expect(open().resume()).rejects.toThrow('损坏')
  expect(f.commit).toHaveBeenCalledOnce()
  open().discard()
})

it('stops before registration on loss of the editing lease', async () => {
  f.upload.mockImplementationOnce(async (_, { signal }) => {
    valid = false
    notify()
    expect(signal.aborted).toBe(true)
    return { url }
  })
  await expect(open().save(file)).rejects.toThrow('未确认')
  expect(f.register).not.toHaveBeenCalled()
  expect(f.commit).not.toHaveBeenCalled()
})
