import { expect, it, vi } from 'vitest'
import { CanvasPresence } from '../src/collaboration/presence'

const room = { type: 'room.ready', canvasId: '42', payload: {} }
const changed = { ...room, type: 'presence.changed' }
const page = (id: string, count = 1, nextCursor: string | null = null) => ({
  status: 'AVAILABLE', userCount: count, nextCursor,
  items: [{ userId: id, displayName: '成员\u200b' + id, connectionCount: 2, avatarUrl: 'invalid' }],
})

it('merges paged users without counting duplicate connections or exposing partial lists', async () => {
  const presence = vi.fn().mockResolvedValueOnce(page('1', 2, '10')).mockResolvedValueOnce(page('2', 2))
  const publish = vi.fn()
  const people = new CanvasPresence({ presence }, publish)
  people.receive(room)
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce())
  expect(presence.mock.calls).toEqual([[undefined], ['10']])
  expect(people.snapshot).toMatchObject({ userCount: 2, items: [
    { displayName: '成员1', avatarUrl: null }, { displayName: '成员2', avatarUrl: null },
  ] })
})

it('prefers a later heartbeat and ignores responses from a closed connection', async () => {
  const publish = vi.fn()
  const people = new CanvasPresence({ presence: async () => page('1') }, publish)
  people.receive(room)
  people.receive({ ...room, type: 'heartbeat.ack', payload: { people: page('2') } })
  await Promise.resolve()
  expect(people.snapshot.items[0].userId).toBe('2')
  people.receive(changed)
  people.dispose()
  await Promise.resolve()
  expect(people.snapshot.status).toBe('UNAVAILABLE')
  expect(publish).toHaveBeenCalledOnce()
})

it('coalesces changes during a fetch and degrades only the member list on failure', async () => {
  const presence = vi.fn().mockResolvedValueOnce(page('1')).mockResolvedValueOnce(page('2')).mockRejectedValueOnce(new Error('offline'))
  const publish = vi.fn()
  const people = new CanvasPresence({ presence }, publish)
  people.receive(room)
  people.receive(changed)
  people.receive(changed)
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce())
  expect(people.snapshot.items[0].userId).toBe('2')
  people.receive(changed)
  await vi.waitFor(() => expect(people.snapshot.status).toBe('UNAVAILABLE'))
  people.receive({ ...room, payload: { people: { status: 'AVAILABLE', items: null } } })
  expect(people.snapshot.items).toEqual([])
})
