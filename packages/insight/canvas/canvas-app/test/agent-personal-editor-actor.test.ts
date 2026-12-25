import { expect, it, vi } from 'vitest'

const update = vi.hoisted(() => vi.fn())
vi.mock('@/api/workflow', () => ({ updateCanvas: update, saveFlow: vi.fn(), excuteWorkFlow: vi.fn() }))
import { createFlowStoreApi } from '../legacy/src/store/flowStoreCore'

it('pins the queued director project write to its desktop account', async () => {
  const store = createFlowStoreApi()
  store.setState({ canvasId: '17', versionNumber: '1' })
  update.mockResolvedValue({ code: 'SUCCESS', data: { versionNumber: '2' } })
  await store.getState().actions.partialUpdate('17', { updateNodes: [{ id: 'desk', data: { params: {} } }] }, undefined, '42', 'test')
  expect(update).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ receiptMode: 'agent', headers: { 'x-canvas-actor': '42', 'x-canvas-environment': 'test' } }))
})


it('reports an unknown result when the server omits the version', async () => {
  const store = createFlowStoreApi()
  store.setState({ canvasId: '17', versionNumber: '1' })
  update.mockResolvedValue({ code: 'SUCCESS', data: {} })
  await expect(store.getState().actions.partialUpdate('17', {}, undefined, '42', 'test')).rejects.toMatchObject({ requestPhase: 'sent_unknown' })
})


it('does not dispatch a queued account-bound edit after switching canvases', async () => {
  const store = createFlowStoreApi()
  store.setState({ canvasId: '18', versionNumber: '1' })
  update.mockClear()
  await expect(store.getState().actions.partialUpdate('17', {}, undefined, '42', 'test')).rejects.toMatchObject({ requestPhase: 'not_sent' })
  expect(update).not.toHaveBeenCalled()
})

it('checks the personal formal source after sizing and before changing or saving the graph', async () => {
  const store = createFlowStoreApi()
  store.setState({ canvasId: '17', versionNumber: '1', nodes: [], edges: [] })
  update.mockClear()
  await expect(store.getState().actions.dragAddNode(
    { id: 'formal', type: 'video', position: { x: 0, y: 0 }, data: { value: '' } },
    { id: 'edge', source: 'source', target: 'formal', sourceHandle: 'video_source', targetHandle: 'video_target' },
    { beforeCreate: () => { throw new Error('source changed') } },
  )).rejects.toThrow('source changed')
  expect(store.getState().nodes).toEqual([])
  expect(store.getState().edges).toEqual([])
  expect(update).not.toHaveBeenCalled()
})
