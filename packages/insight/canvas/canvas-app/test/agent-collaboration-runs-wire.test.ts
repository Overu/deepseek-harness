import { afterEach, expect, it, vi } from 'vitest'
import { CanvasRuns, parseWorkflowTaskResponse, runFinished, type RunQuote } from '../src/collaboration/runs'
import { createCanvasApi } from '../src/collaboration/transport'

function storage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size }, clear: () => map.clear(), getItem: key => map.get(key) ?? null,
    key: index => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key)
    },
    setItem: (key, value) => {
      map.set(key, value)
    },
  }
}
const quote: RunQuote = { original_points: 4, discounted_points: 3, discount_applied: true, canvas_version: '12', billing_account_id: '55', pricing_version: 'price-1', can_submit: true }
const session = { sessionId: 'session', sessionEpoch: '8', connectionId: 'connection' }
afterEach(() => vi.unstubAllGlobals())

it('preserves task Long values without rewriting strings and keeps status until billing finishes', () => {
  expect(parseWorkflowTaskResponse('{"taskId":9223372036854775807,"other":"\\\"taskId\\\":123"}')).toEqual({ taskId: '9223372036854775807', other: '"taskId":123' })
  expect(runFinished({ taskId: '1', canvasId: '9', actorUserId: '42', accountId: '55', status: 'SUCCEEDED', dispatchStatus: 'DISPATCHED', billingStatus: 'PENDING' })).toBe(false)
  expect(runFinished({ taskId: '1', canvasId: '9', actorUserId: '42', accountId: '55', status: 'SUCCEEDED', dispatchStatus: 'DISPATCHED', billingStatus: 'SETTLED' })).toBe(true)
})

it('persists the scoped intent before dispatch and resolves a lost acknowledgement with the original command', async () => {
  const saved = storage()
  const request = vi.fn(async () => { throw new Error('connection lost') })
  const api = new CanvasRuns('9', '42', 'test', saved, request)
  const intent = await api.prepare(quote, ['b', 'a', 'a'], 'single')
  expect(intent.payload.targetNodeIds).toEqual(['a', 'b'])
  const dispatch = vi.fn(() => expect(api.pending()).toEqual([intent]))
  await expect(api.send(intent, () => session, dispatch)).rejects.toThrow('connection lost')
  expect(dispatch).toHaveBeenCalledOnce()
  expect(request).toHaveBeenCalledOnce()
  await expect(api.send(intent, () => session)).rejects.toMatchObject({ code: 'REQUEST_RESULT_UNKNOWN' })
  expect(request).toHaveBeenCalledOnce()
  const accepted = { commandId: intent.commandId, actorUserId: '42', accountId: '55', taskId: '9223372036854775807', pricingVersion: 'price-1', status: 'ACCEPTED' }
  request.mockResolvedValueOnce({ commandId: intent.commandId, status: 'COMMITTED', result: accepted } as never)
  await expect(api.resolve(intent)).resolves.toEqual({ status: 'COMMITTED', result: accepted })
  expect(api.pending()).toEqual([])
  expect(request.mock.calls[1][0]).toContain('/canvases/9/commands/' + intent.commandId)
  expect(new CanvasRuns('9', '42', 'production', saved, request).pending()).toEqual([])
})

it('retains the original record for missing or foreign receipts and cancels only the original hash', async () => {
  const saved = storage()
  const request = vi.fn(async () => ({ status: 'NOT_FOUND', result: null }))
  const api = new CanvasRuns('9', '42', 'test', saved, request)
  const intent = await api.prepare(quote, ['a'], 'single')
  const wrong = { commandId: intent.commandId, actorUserId: '42', accountId: '56', taskId: '99', pricingVersion: 'price-1', status: 'ACCEPTED' }
  request.mockResolvedValueOnce(wrong as never)
  await expect(api.send(intent, () => session)).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  request.mockResolvedValueOnce({ commandId: intent.commandId, status: 'NOT_FOUND', result: null } as never)
  await expect(api.resolve(intent)).resolves.toEqual({ status: 'NOT_FOUND', result: null })
  expect(api.pending()).toEqual([intent])
  request.mockResolvedValueOnce({ commandId: intent.commandId, status: 'CANCELLED', result: null } as never)
  await api.resolve(intent, true)
  expect(request).toHaveBeenLastCalledWith(expect.stringContaining('/cancel'), { requestHash: intent.requestHash })
  expect(api.pending()).toEqual([])
})

it('rejects malformed quote and never submits when the session has disappeared', async () => {
  const request = vi.fn(async () => ({ ...quote, discounted_points: -1 }))
  const api = new CanvasRuns('9', '42', 'test', storage(), request)
  await expect(api.quote('12', ['a'], 'single')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  const intent = await api.prepare(quote, ['a'], 'single')
  await expect(api.send(intent, () => undefined)).resolves.toBeUndefined()
  expect(request).toHaveBeenCalledOnce()
  expect(api.pending()).toEqual([])
})

it('does not dispatch when intent persistence fails or the intent changes', async () => {
  const saved = storage()
  const request = vi.fn()
  const api = new CanvasRuns('9', '42', 'test', saved, request)
  const intent = await api.prepare(quote, ['a'], 'single')
  await expect(api.send({ ...intent, payload: { ...intent.payload, maxPoints: 999 } }, () => session))
    .rejects.toMatchObject({ code: 'INTENT_CHANGED' })
  saved.setItem = () => { throw new Error('full') }
  await expect(api.send(intent, () => session)).rejects.toMatchObject({ code: 'DRAFT_STORAGE_UNAVAILABLE' })
  expect(request).not.toHaveBeenCalled()
})

it('rejects task status from a different canvas or original actor', async () => {
  const request = vi.fn(async () => ({ taskId: '99', canvasId: '9', actorUserId: '43', accountId: '55',
    status: 'RUNNING', dispatchStatus: 'DISPATCHED', billingStatus: 'PENDING' }))
  const api = new CanvasRuns('9', '42', 'test', storage(), request)
  await expect(api.read('99')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  request.mockResolvedValueOnce({ taskId: '99', canvasId: '10', actorUserId: '42', accountId: '55',
    status: 'RUNNING', dispatchStatus: 'DISPATCHED', billingStatus: 'PENDING' })
  await expect(api.read('99')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
})

it('handles the legacy task envelope and sends account-bound requests through the desktop gateway', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input)
    if (path.endsWith('/identity')) return Response.json({ userId: '42', environment: 'test' })
    if (path.includes('getTask')) return new Response('{"code":"SUCCESS","data":{"taskId":9223372036854775807,"canvasId":"9","actorUserId":"42","accountId":"55","status":"SUCCESS","dispatchStatus":"DISPATCHED","billingStatus":"SETTLED"}}')
    return Response.json({ code: 'OK', data: quote })
  })
  vi.stubGlobal('fetch', fetch)
  const api = createCanvasApi('9')
  await api.ensureIdentity()
  const runs = api.runs!(storage())
  expect(await runs.quote('12', ['a'], 'single')).toEqual(quote)
  expect(await runs.read('9223372036854775807')).toMatchObject({ taskId: '9223372036854775807', status: 'SUCCEEDED' })
  for (const [, init] of fetch.mock.calls.slice(1)) expect(init?.headers).toMatchObject({ 'x-canvas-actor': '42' })
})

it('requires group targets to be the sole total target and rejects malformed effective IDs', async () => {
  const request = vi.fn()
  const api = new CanvasRuns('9', '42', 'test', storage(), request)
  await expect(api.prepare(quote, ['g'], 'single', 'g')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await expect(api.prepare(quote, ['g', 'n'], 'total', 'g')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  const intent = await api.prepare(quote, ['g'], 'total', 'g')
  expect(intent.payload).toMatchObject({ targetNodeIds: ['g'], executeStrategy: 'total', groupId: 'g' })
  request.mockResolvedValueOnce({ commandId: intent.commandId, actorUserId: '42', accountId: '55', taskId: '99',
    pricingVersion: 'price-1', status: 'ACCEPTED', groupId: 'g', effectiveNodeIds: ['a', 'a'] })
  await expect(api.send(intent, () => session)).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  expect(api.pending()).toEqual([intent])
})
