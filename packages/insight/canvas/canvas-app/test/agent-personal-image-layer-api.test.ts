import { beforeEach, expect, it, vi } from 'vitest'
import type { CanvasViewBinding } from '../src/canvas-service-binding'

const fixture = vi.hoisted(() => ({ binding: undefined as any, request: vi.fn() }))
vi.mock('../src/request', () => ({ request: fixture.request }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => fixture.binding }))
import { personalImageLayerApi } from '../src/collaboration/personalImageLayerApi'

const deferred = <T>() => { let resolve!: (value: T) => void; const promise =
  new Promise<T>((done) => { resolve = done }); return { promise, resolve } }
beforeEach(() => {
  vi.clearAllMocks()
  fixture.binding = { canvasId: '12', store: { getState: () => ({ canvasId: '12', actions: { setVersionNumber: vi.fn() } }) },
    barrier: { runPolling: async (run: () => Promise<unknown>,
      check: (result: unknown) => boolean) => { const result = await run(); check(result); return result } } }
  fixture.request.mockResolvedValue({ code: 'SUCCESS', data: { records: [], total: 0 } })
})
it('binds recovery and asset requests to the initiating actor and environment', async () => {
  const api = personalImageLayerApi(fixture.binding as CanvasViewBinding, '4', 'test', new AbortController().signal)
  await api.list('12', 1, 20)
  await api.asset({ canvasId: '12', nodeId: 'tool', fileUrl: 'https://example.test/a.png' })
  await api.addAssets([])
  for (const call of fixture.request.mock.calls) expect(call[2]).toMatchObject({ receiptMode: 'agent', headers: { 'x-canvas-actor': '4', 'x-canvas-environment': 'test' } })
  expect(fixture.request.mock.calls[0]).toMatchObject(['game-ai-editor-center/api/v2/workflow/external-task/list',
    { canvasId: '12', type: 'IMAGE_LAYERING', page: 1, pageSize: 20 }, { method: 'GET' }])
})
it('rejects a response after the canvas view is replaced', async () => {
  const gate = deferred<object>()
  fixture.request.mockReturnValueOnce(gate.promise)
  const api = personalImageLayerApi(fixture.binding as CanvasViewBinding, '4', 'test', new AbortController().signal)
  const waiting = api.list('12', 1, 20)
  fixture.binding = { ...fixture.binding }
  gate.resolve({ code: 'SUCCESS', data: { records: [], total: 0 } })
  await expect(waiting).rejects.toThrow('画布状态已变化')
})
