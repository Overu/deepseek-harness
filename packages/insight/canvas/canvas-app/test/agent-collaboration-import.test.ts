// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { CollaborationView } from '../src/collaboration/view'

const mock = vi.hoisted(() => ({
  binding: vi.fn(), upload: vi.fn(), validate: vi.fn(), error: vi.fn(), info: vi.fn(),
  apply: vi.fn(), select: vi.fn(), release: vi.fn(), prepare: vi.fn(), material: vi.fn(),
}))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: mock.binding }))
vi.mock('sonner', () => ({ toast: { error: mock.error, info: mock.info } }))
vi.mock('../src/collaboration/uploads', () => ({
  canvasUploadCopy: { paused: '暂停' }, uploadCanvasMaterial: mock.upload, validateCanvasMedia: mock.validate,
}))
import { importCanvasFiles } from '../src/collaboration/importMedia'

const image = new File(['a'], 'one.png', { type: 'image/png' })
const video = new File(['b'], 'two.mp4', { type: 'video/mp4' })
const target = { id: 'i', type: 'image', data: {}, position: { x: 12, y: 13 } }
let version = '25'
let state = { canEdit: true, actorUserId: '2', selectedId: '', locked: false }
let detach: () => void
const view = Object.assign(Object.create(null), {
  getState: () => state, graph: { version: () => version, apply: mock.apply },
  prepareImport: mock.prepare, select: mock.select, material: mock.material, release: mock.release,
}) as CollaborationView
beforeEach(() => {
  vi.resetAllMocks()
  version = '25'
  state = { canEdit: true, actorUserId: '2', selectedId: '', locked: false }
  mock.binding.mockReturnValue({ canvasId: '4', collaboration: view,
    onRelease: (fn: () => void) => { detach = fn; return () => {} }, store: { getState: () => ({ nodes: [] }) } })
  mock.prepare.mockResolvedValue(() => true)
  mock.select.mockImplementation(async (id) => { state = { ...state, selectedId: id, locked: true } })
  mock.material.mockImplementation(async (_, resolve) => resolve(() => true))
  mock.upload.mockImplementation(async (_, _actor, _id, _kind, file) => 'https://assets.test/' + file.name)
})

it('registers unique dropped files in order and commits one undoable batch', async () => {
  await importCanvasFiles(view, [image, image, video], target.position, () => target)
  expect(mock.upload).toHaveBeenCalledTimes(2)
  expect(mock.apply).toHaveBeenCalledWith({ type: 'createBatch', items: [
    { type: 'create', nodeType: 'image', nodeId: mock.upload.mock.calls[0][2], position: target.position, content: { type: 'media', url: 'https://assets.test/one.png' } },
    { type: 'create', nodeType: 'video', nodeId: mock.upload.mock.calls[1][2], position: { x: 52, y: 53 }, content: { type: 'media', url: 'https://assets.test/two.mp4' } },
  ] }, '25')
  expect(mock.select).not.toHaveBeenCalled()
})
it('holds a matching drop target only during replacement', async () => {
  await importCanvasFiles(view, [image], target.position, () => target)
  expect(mock.select).toHaveBeenCalledWith('i')
  expect(mock.material).toHaveBeenCalledWith('i', expect.any(Function))
  expect(mock.release).toHaveBeenCalledWith('i')
  expect(mock.apply).not.toHaveBeenCalled()
})
it('does not register files after an edit during validation', async () => {
  mock.validate.mockImplementation(async () => { version = '26' })
  await importCanvasFiles(view, [image], target.position, () => target)
  expect(mock.upload).not.toHaveBeenCalled()
  expect(mock.select).not.toHaveBeenCalled()
  expect(mock.error).toHaveBeenCalled()
})
it.each(['detach', 'session', 'failed'] as const)('skips the whole graph batch after %s', async (reason) => {
  let active = true
  mock.prepare.mockResolvedValue(() => active)
  mock.upload.mockImplementationOnce(async () => {
    if (reason === 'detach') detach()
    if (reason === 'session') active = false
    if (reason === 'failed') throw new Error('upload failed')
    return 'https://assets.test/one.png'
  })
  await importCanvasFiles(view, [image], target.position, () => undefined)
  expect(mock.apply).not.toHaveBeenCalled()
})
