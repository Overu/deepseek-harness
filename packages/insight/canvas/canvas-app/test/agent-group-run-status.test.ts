import { afterEach, expect, it, vi } from 'vitest'
import { createGroupRuns, groupRunsFor, type ActiveGroupRun } from '../src/collaboration/groupRuns'
import { createCanvasApi } from '../src/collaboration/transport'

afterEach(() => vi.unstubAllGlobals())

it('uses the current desktop actor and accepts only exact group-run response fields', async () => {
  const taskId = '9223372036854775807'
  const data = [null, { status: 'ACCEPTED', canInterrupt: true, taskId }, true]
  const fetch = vi.fn(async (path: string, _init: RequestInit) => {
    if (path.endsWith('/identity')) return Response.json({ userId: '42', environment: 'test' })
    return Response.json({ code: 'OK', data: data.shift() })
  })
  vi.stubGlobal('fetch', fetch)
  const api = createCanvasApi('9')
  await api.ensureIdentity()
  expect(await api.groupRuns!.read('g-1')).toBeNull()
  expect(await api.groupRuns!.read('g-1')).toEqual({ status: 'ACCEPTED', canInterrupt: true, taskId })
  await api.groupRuns!.interrupt('g-1', taskId)
  expect(fetch.mock.calls.at(-1)).toEqual([expect.stringMatching(/\/canvases\/9\/group-runs\/g-1\/interrupt$/),
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ taskId }), headers: expect.objectContaining({ 'x-canvas-actor': '42' }) })])
  await expect(api.groupRuns!.read('..')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(fetch).toHaveBeenCalledTimes(4)
})

it.each([false, {}, { status: 'RUNNING', canInterrupt: true }, { status: 'STOPPING', canInterrupt: true, taskId: 42 }])(
  'does not grant controls on malformed status %#', async (raw) => {
    await expect(createGroupRuns(async () => raw).read('g')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  })

it.each(['other', 'replaced', 'stopping', 'disconnect', 'finished'] as const)('checks the current group before interruption after %s', async (reason) => {
  let stamp = 1
  const interrupt = vi.fn()
  const group = groupRunsFor({ interrupt, async read(): Promise<ActiveGroupRun | null> {
    if (reason === 'disconnect') stamp++
    if (reason === 'other') return { status: 'RUNNING', canInterrupt: false }
    if (reason === 'finished') return null
    return { status: reason === 'stopping' ? 'STOPPING' : 'RUNNING', canInterrupt: true, taskId: reason === 'replaced' ? '45' : '44' }
  } }, () => stamp)
  await expect(group.interrupt('g', '44')).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  expect(interrupt).not.toHaveBeenCalled()
})

it('coalesces rapid interrupt clicks on the same authorized task', async () => {
  const interrupt = vi.fn()
  const group = groupRunsFor({ interrupt, read: async () => ({ status: 'RUNNING', canInterrupt: true, taskId: '41' }) }, () => 1)
  const first = group.interrupt('g', '41')
  await expect(group.interrupt('g', '41')).rejects.toMatchObject({ code: 'EDITOR_BUSY' })
  await first
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('g', '41')
})
