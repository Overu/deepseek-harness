import { expect, it, vi } from 'vitest'
import { CanvasSessions } from '../src/collaboration/sessions'
import { CollaborationModel } from '../src/collaboration/model'
import { CollaborationError } from '../src/collaboration/protocol'

it.each(['before-acceptance', 'after-acceptance'])('keeps takeover explicit after a lost reply %s', async (failure) => {
  const model = new CollaborationModel()
  const result = { actorUserId: '42', sessionEpoch: '13', sessionId: 'new', ticket: 'test', connectionId: 'test',
    expiresAt: '2099-01-01T00:00:00.000Z', ticketExpiresAt: '2099-01-01T00:00:00.000Z' }
  let accepted = 0
  const createSession = vi.fn(async () => {
    if (!accepted) accepted++
    return result
  }).mockImplementationOnce(async () => {
    if (failure === 'after-acceptance') accepted++
    throw new CollaborationError('NETWORK_ERROR', '断线', {}, true)
  })
  const sessions = new CanvasSessions({ createSession, resume: vi.fn() }, model, 'client')
  model.takeoverRequired('12')
  await expect(sessions.takeOver()).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
  expect(model.getSnapshot()).toMatchObject({ edit: 'takeover-required', takeoverEpoch: '12' })
  await expect(sessions.open()).rejects.toMatchObject({ code: 'SESSION_RESULT_UNKNOWN' })
  expect(createSession).toHaveBeenCalledTimes(1)
  await sessions.takeOver()
  expect(createSession.mock.calls[0]).toEqual(createSession.mock.calls[1])
  expect(accepted).toBe(1)
  expect(model.getSnapshot().edit).toBe('active')
})
