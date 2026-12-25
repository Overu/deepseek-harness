import { expect, it, vi } from 'vitest'
import { CanvasToolRuns, toolFinished, type ToolInput, type ToolQuote } from '../src/collaboration/toolRuns'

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

const input: ToolInput = { expectedCanvasVersion: '12', type: 'VIDEO_PROCESS', nodeId: 'video1', data: { url: 'https://example.test/video.mp4' } }
const quote: ToolQuote = { original_points: 4, discounted_points: 3, discount_applied: true, canvas_version: '12', billing_account_id: '55',
  pricing_version: 'p1', tool_type: input.type, node_id: input.nodeId, can_submit: true, block_reason: null }
const identity = { sessionId: 'session', sessionEpoch: '7', connectionId: 'connection' }

it('quotes only the specified version, node and tool', async () => {
  const request = vi.fn(async () => quote)
  const runs = new CanvasToolRuns('9', '42', 'test', storage(), request)
  expect(await runs.quote(input)).toEqual(quote)
  expect(request).toHaveBeenCalledExactlyOnceWith('/game-ai-editor-center/api/v2/workflow/external-task?canvasId=9&quote=true', input)
  request.mockResolvedValueOnce({ ...quote, node_id: 'other' })
  await expect(runs.quote(input)).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
})

it('persists an attempted submission before dispatch, resolves a lost response and isolates accounts and environments', async () => {
  const saved = storage()
  const request = vi.fn(async (_path: string, _body?: object, _method?: 'GET' | 'POST'): Promise<unknown> => { throw new Error('offline') })
  const runs = new CanvasToolRuns('9', '42', 'test', saved, request)
  const prepared = await runs.prepare(input, quote)
  const dispatch = vi.fn(() => expect(runs.records()[0].attempted).toBe(true))
  await expect(runs.send(prepared, identity, undefined, dispatch)).rejects.toThrow('offline')
  expect(dispatch).toHaveBeenCalledOnce()
  await expect(runs.send(prepared, identity)).rejects.toMatchObject({ code: 'TOOL_RESULT_UNKNOWN' })
  expect(request).toHaveBeenCalledOnce()
  expect(new CanvasToolRuns('9', '42', 'production', saved, request).records()).toEqual([])
  expect(new CanvasToolRuns('9', '43', 'test', saved, request).records()).toEqual([])
  const accepted = { commandId: prepared.intent.commandId, taskId: '9223372036854775807', externalTaskId: 'ext',
    actorUserId: '42', status: 'ACCEPTED', accountId: '55', pricingVersion: 'p1' }
  request.mockResolvedValueOnce({ commandId: prepared.intent.commandId, status: 'COMMITTED', result: accepted })
  const resolved = await runs.resolve(prepared)
  expect(resolved.accepted).toEqual(accepted)
  expect(request).toHaveBeenLastCalledWith(expect.stringContaining('/commands/' + prepared.intent.commandId), undefined, 'GET')
  expect(runs.records()[0].accepted).toEqual(accepted)
})

it('retains the task through completion until its billing state settles', async () => {
  const request = vi.fn(async (): Promise<unknown> => null)
  const runs = new CanvasToolRuns('9', '42', 'test', storage(), request)
  const prepared = await runs.prepare(input, quote)
  const accepted = { commandId: prepared.intent.commandId, taskId: '99', externalTaskId: 'ext', actorUserId: '42',
    status: 'ACCEPTED', accountId: '55', pricingVersion: 'p1' }
  request.mockResolvedValueOnce(accepted)
  const sent = await runs.send(prepared, identity)
  const task = { taskId: '99', externalTaskId: 'ext', actorUserId: '42', canvasId: '9', status: 'SUCCEEDED',
    dispatchStatus: 'DISPATCHED', accountId: '55', pricingVersion: 'p1', failureCode: null, billingStatus: 'RESERVED',
    deductDetailId: null, result: { url: 'https://example.test/result.mp4' } }
  request.mockResolvedValueOnce(task)
  const unsettled = await runs.read(sent)
  expect(toolFinished(unsettled)).toBe(false)
  await expect(runs.dismiss(unsettled)).rejects.toMatchObject({ code: 'TOOL_RESULT_UNKNOWN' })
  request.mockResolvedValueOnce({ ...task, billingStatus: 'SETTLED', deductDetailId: '5' })
  const settled = await runs.read(unsettled)
  expect(toolFinished(settled)).toBe(true)
  await expect(runs.dismiss(settled)).rejects.toMatchObject({ code: 'TOOL_RESULT_UNKNOWN' })
  await runs.confirmProjection(settled)
  await runs.dismiss(settled)
  expect(runs.records()).toEqual([])
})

it('does not dispatch when storage is unavailable or the frozen intent was changed', async () => {
  const saved = storage()
  const request = vi.fn()
  const runs = new CanvasToolRuns('9', '42', 'test', saved, request)
  const prepared = await runs.prepare(input, quote)
  await expect(
    runs.send(
      { ...prepared, intent: { ...prepared.intent, payload: { ...prepared.intent.payload, maxPoints: 999 } } },
      identity))
    .rejects.toMatchObject({ code: 'INTENT_CHANGED' })
  saved.setItem = () => { throw new Error('full') }
  await expect(runs.send(prepared, identity)).rejects.toMatchObject({ code: 'DRAFT_STORAGE_UNAVAILABLE' })
  expect(request).not.toHaveBeenCalled()
})

it('rejects foreign receipts without discarding the original intent', async () => {
  const request = vi.fn(async (): Promise<unknown> => null)
  const runs = new CanvasToolRuns('9', '42', 'test', storage(), request)
  const prepared = await runs.prepare(input, quote)
  request.mockResolvedValueOnce({ commandId: prepared.intent.commandId, taskId: '99', externalTaskId: 'ext',
    actorUserId: '43', status: 'ACCEPTED', accountId: '55', pricingVersion: 'p1' })
  await expect(runs.send(prepared, identity)).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  expect(runs.records()[0]).toMatchObject({ attempted: true, accepted: null })
})

it('queries an uncertain command before continuing with its original payload and id', async () => {
  const request = vi.fn(async (): Promise<unknown> => { throw new Error('offline') })
  const runs = new CanvasToolRuns('9', '42', 'test', storage(), request)
  const original = await runs.prepare(input, quote)
  await expect(runs.send(original, identity)).rejects.toThrow('offline')
  await expect(runs.prepare(input, quote)).rejects.toMatchObject({ code: 'TOOL_PENDING' })
  const accepted = { commandId: original.intent.commandId, taskId: '99', externalTaskId: 'ext',
    actorUserId: '42', status: 'ACCEPTED', accountId: '55', pricingVersion: 'p1' }
  request.mockResolvedValueOnce({ commandId: original.intent.commandId, status: 'NOT_FOUND', result: null })
  request.mockResolvedValueOnce(accepted)
  const editingSession = { ...identity, ticket: 'socket-only' }
  expect((await runs.continueOriginal(original, editingSession)).accepted).toEqual(accepted)
  expect(request.mock.calls[1][0]).toContain('/commands/' + original.intent.commandId)
  expect(request.mock.calls[2][1]).toEqual({ ...original.intent.payload, ...identity, commandId: original.intent.commandId })
})

it('does not dispatch when the caller revokes permission before submission', async () => {
  const request = vi.fn()
  const runs = new CanvasToolRuns('9', '42', 'test', storage(), request)
  const original = await runs.prepare(input, quote)
  await expect(runs.send(original, identity, () => { throw new Error('lock lost') })).rejects.toThrow('lock lost')
  expect(request).not.toHaveBeenCalled()
  expect(runs.records()[0].attempted).toBe(false)
})
