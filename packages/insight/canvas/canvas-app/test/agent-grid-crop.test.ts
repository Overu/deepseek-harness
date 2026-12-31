import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanvasSnapshot } from '../src/collaboration/protocol'

const mock = vi.hoisted(() => ({ binding: undefined as object | undefined, crop: vi.fn(), upload: vi.fn(), validate: vi.fn() }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => mock.binding }))
vi.mock('../src/collaboration/uploads', () => ({ canvasUploadCopy: { paused: '已暂停' }, uploadCanvasMaterial: mock.upload, validateCanvasMedia: mock.validate }))
vi.mock('@/components/canvasFlow/customNode/image/gridCropImage', async importOriginal => ({
  ...(await importOriginal<typeof import('../legacy/src/components/canvasFlow/customNode/image/gridCropImage')>()), cropAndUploadGridImage: mock.crop,
}))
import { groupRevisions } from '../src/collaboration/graph'
import { planGraphAction } from '../src/collaboration/graphActions'
import { planGridCrop, runGridCrop, type GridCropAction } from '../src/collaboration/gridCrop'
import type { CollaborationView } from '../src/collaboration/view'

const sourceUrl = 'https://example.test/original.png'
const catalog = { modelsMap: {}, modelNodePermission: null }
const action = (): GridCropAction => ({ type: 'gridCrop', id: 'source', sourceUrl, groupId: 'crop-group', crops: [
  { nodeId: 'one', index: 0, row: 1, column: 1, x: 0, y: 0, width: 100, height: 100, url: 'https://example.test/one.png' },
  { nodeId: 'two', index: 1, row: 1, column: 2, x: 100, y: 0, width: 100, height: 100, url: 'https://example.test/two.png' },
] })
const snapshot = (): CanvasSnapshot => ({ canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: '',
  collaborationMode: 'COLLAB', writeProtocol: 'COLLAB', collaborationVersion: '8', permissions: { canRead: true, canEdit: true, canExecute: true },
  graph: { nodes: [
    { id: 'parent', type: 'group', position: { x: 100, y: 200 }, data: {} },
    { id: 'source', type: 'image', position: { x: 10, y: 20 }, parentId: 'parent', width: 200, data: { value: sourceUrl } },
  ], edges: [] }, nodeRevisions: { source: '4', parent: '1' }, edgeRevisions: {} })

describe('collaborative grid crop', () => {
  it('uses the baseline layout and publishes source check, group and registered children together', () => {
    const operations = planGridCrop(snapshot(), action(), catalog)
    expect(planGraphAction(snapshot(), action(), catalog)).toHaveLength(4)
    expect(operations).toHaveLength(4)
    expect(groupRevisions(snapshot(), operations)).toEqual({ source: '4' })
    expect(operations[0]).toMatchObject({ type: 'patchNode', nodeId: 'source', nodeRevision: '4', patch: {} })
    expect(operations[1]).toMatchObject({ type: 'createNode', nodeId: 'crop-group', nodeType: 'group', position: { x: 390, y: 220 } })
    expect(operations[2]).toMatchObject({ type: 'createNode', nodeId: 'one', nodeType: 'image', data: { value: 'https://example.test/one.png', type: 'upload' }, extra: { parentId: 'crop-group', extent: 'parent' } })
    expect(operations[3]).toMatchObject({ type: 'createNode', nodeId: 'two', extra: { parentId: 'crop-group' } })
  })
  it('rejects changed source, invalid crop geometry, duplicate IDs and invalid asset URLs', () => {
    const state = snapshot(); state.graph.nodes[1].data.value = 'https://example.test/changed.png'
    expect(() => planGridCrop(state, action(), catalog)).toThrow()
    const bad = action(); bad.crops[1].x = 99
    expect(() => planGridCrop(snapshot(), bad, catalog)).toThrow()
    bad.crops[1].x = 100; bad.crops[1].nodeId = bad.crops[0].nodeId
    expect(() => planGridCrop(snapshot(), bad, catalog)).toThrow()
    bad.crops[1].nodeId = 'two'; bad.crops[1].url = 'javascript:bad'
    expect(() => planGridCrop(snapshot(), bad, catalog)).toThrow()
  })
})

describe('crop uploads', () => {
  const state = { actorUserId: '2', canEdit: true }
  const save = vi.fn(), flush = vi.fn(), current = vi.fn()
  const edit = { version: '8', isCurrent: current, save, recordActivity: vi.fn() }
  const view = { graph: { edit: () => edit, flushParameters: flush }, getState: () => state } as CollaborationView
  beforeEach(() => {
    vi.clearAllMocks()
    current.mockReturnValue(true); save.mockResolvedValue(['crop-group', 'one', 'two']); flush.mockResolvedValue(undefined)
    mock.validate.mockResolvedValue(undefined); mock.upload.mockResolvedValue('https://example.test/one.png')
    mock.binding = { canvasId: '1', collaboration: view, store: { getState: () => ({ nodes: [{ id: 'source', data: { value: sourceUrl } }] }) }, onRelease: () => () => {} }
  })
  it('flushes pending edits, registers each crop against its child ID and saves once', async () => {
    mock.crop.mockImplementation(async ({ upload, assertActive }) => {
      assertActive()
      const crops = []
      for (const rect of action().crops) {
        const url = await upload(new File(['a'], 'crop.png'), rect)
        crops.push({ ...rect, url })
      }
      return crops
    })
    await runGridCrop(view, 'source', sourceUrl, 2, 1, new AbortController().signal)
    expect(edit.recordActivity).toHaveBeenCalledTimes(3)
    expect(flush).toHaveBeenCalledWith('source')
    expect(mock.upload).toHaveBeenCalledWith('1', '2', expect.any(String), 'image', expect.any(File), expect.any(Function), expect.any(AbortSignal))
    expect(mock.upload).toHaveBeenCalledTimes(2)
    expect(mock.upload.mock.calls[0][2]).not.toBe(mock.upload.mock.calls[1][2])
    expect(save).toHaveBeenCalledOnce()
    expect(save.mock.calls[0][0]).toMatchObject({ type: 'gridCrop', id: 'source', sourceUrl, crops: [{ url: 'https://example.test/one.png' }, { url: 'https://example.test/one.png' }] })
  })
  it('stops and reports possible uploaded assets when the lock or version changes during upload', async () => {
    mock.crop.mockImplementation(async ({ upload }) => {
      const rect = action().crops[0]
      await upload(new File(['a'], 'crop.png'), rect)
      return [rect]
    })
    mock.upload.mockImplementation(async () => { current.mockReturnValue(false); return 'https://example.test/one.png' })
    await expect(runGridCrop(view, 'source', sourceUrl, 2, 1, new AbortController().signal)).rejects.toThrow('部分裁切素材可能已上传')
    expect(save).not.toHaveBeenCalled()
  })
  it('does not begin upload after permission or source changes', async () => {
    current.mockReturnValue(false)
    await expect(runGridCrop(view, 'source', sourceUrl, 2, 1, new AbortController().signal)).rejects.toThrow()
    expect(mock.upload).not.toHaveBeenCalled()
  })
})
