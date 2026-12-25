import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import WebSocket from 'ws'
import { createChannel } from '../canvas-app/src/collaboration/transport.ts'
import { createCollaborationSocketHandler } from '../src/host/collaboration-socket.ts'
import { createCollaborationTickets } from '../src/host/collaboration-tickets.ts'

class Remote extends EventEmitter {
  readyState = WebSocket.OPEN
  bufferedAmount = 0
  sent = []
  send(value) { this.sent.push(value); this.emit('sent', value) }
  terminate() { if (this.readyState === WebSocket.CLOSED) return; this.readyState = WebSocket.CLOSED; this.emit('close') }
}
async function fixture(identity) {
  let profile = { userId: '42', environment: 'test' }, opened
  const remote = new Remote(), peer = new AbortController(), tickets = createCollaborationTickets()
  const handle = tickets.issue('ticket-1', '9', '42', new Date(Date.now() + 30000).toISOString(), identity)
  const handler = createCollaborationSocketHandler(async () => profile, tickets, (url, origin) => {
    opened = { url: new URL(url), origin }
    queueMicrotask(() => remote.emit('open'))
    return remote
  })
  const server = createServer()
  server.on('upgrade', (req, socket, head) => handler(req, socket, head, { signal: peer.signal, principal: { kind: 'owner' } }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const socket = new WebSocket('ws://127.0.0.1:' + server.address().port + '/desktop-canvas/api/collaboration/socket')
  await once(socket, 'open')
  return { socket, remote, peer, handle, base: 'http://127.0.0.1:' + server.address().port, get opened() { return opened }, change(value) { profile = value },
    async close() { socket.terminate(); handler.close(); await new Promise(resolve => server.close(resolve)) } }
}

test('desktop channel waits for room.ready and correlates lock acknowledgements through the Host', async () => {
  const f = await fixture()
  const previous = globalThis.__DSH_TRANSPORT__
  globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: f.base }
  const events = []
  const channel = createChannel('9', event => events.push(event), () => {}, '42')
  try {
    const identity = { sessionId: 'session-1', sessionEpoch: '4', connectionId: 'conn-1' }
    const opened = once(f.remote, 'open')
    const ready = channel.connect(f.handle, identity)
    await opened
    assert.equal(channel.isReady(), false)
    const push = event => f.remote.emit('message', Buffer.from(JSON.stringify({ canvasId: '9', code: 'OK', ...event })), false)
    push({ type: 'room.ready', payload: { latestCommittedVersion: '9007199254740993', locks: [] } })
    await ready
    assert.equal(events[0].payload.latestCommittedVersion, '9007199254740993')
    const sent = once(f.remote, 'sent')
    const payload = { nodeId: 'n', acquireRequestId: 'r', transitionId: 't' }
    const locked = channel.rpc('lock.acquire', payload, 'r')
    assert.deepEqual(JSON.parse((await sent)[0]), { type: 'lock.acquire', canvasId: '9', requestId: 'r', ...identity, payload })
    push({ type: 'lock.acquire.ack', requestId: 'r', payload: { nodeId: 'n', token: 'opaque', lockEpoch: '8' } })
    assert.equal((await locked).lockEpoch, '8')
    const pending = channel.rpc('heartbeat', {}, 'h')
    channel.close()
    await assert.rejects(pending, { code: 'REQUEST_RESULT_UNKNOWN' })
  } finally {
    channel.close()
    if (previous === undefined) delete globalThis.__DSH_TRANSPORT__
    else globalThis.__DSH_TRANSPORT__ = previous
    await f.close()
  }
})

test('authenticated socket fixes cloud origin and refuses messages after the account changes', async () => {
  const f = await fixture()
  try {
    const opened = once(f.remote, 'open')
    f.socket.send(JSON.stringify({ canvasId: '9', actorUserId: '42', ticket: f.handle }))
    await opened
    assert.equal(f.opened.origin, 'https://dynsight-test.insight-aigc.com')
    assert.equal(f.opened.url.searchParams.get('ticket'), 'ticket-1')
    const message = once(f.socket, 'message')
    f.remote.emit('message', Buffer.from(JSON.stringify({ type: 'room.ready', canvasId: '9' })), false)
    assert.equal(JSON.parse((await message)[0].toString()).type, 'room.ready')
    f.change({ userId: '43', environment: 'test' })
    const closed = once(f.socket, 'close')
    f.socket.send(JSON.stringify({ canvasId: '9', type: 'heartbeat', requestId: 'r', payload: {} }))
    await closed
    assert.equal(f.remote.sent.length, 0)
  } finally { await f.close() }
})

test('socket refuses a cloud message addressed to another canvas', async () => {
  const f = await fixture()
  try {
    const opened = once(f.remote, 'open')
    f.socket.send(JSON.stringify({ canvasId: '9', actorUserId: '42', ticket: f.handle }))
    await opened
    const closed = once(f.socket, 'close')
    f.remote.emit('message', Buffer.from(JSON.stringify({ type: 'room.ready', canvasId: '10' })), false)
    await closed
  } finally { await f.close() }
})

test('peer revocation closes both local and cloud channels', async () => {
  const f = await fixture()
  try {
    const opened = once(f.remote, 'open')
    f.socket.send(JSON.stringify({ canvasId: '9', actorUserId: '42', ticket: f.handle }))
    await opened
    const closed = once(f.socket, 'close')
    f.peer.abort()
    await closed
    assert.equal(f.remote.readyState, WebSocket.CLOSED)
  } finally { await f.close() }
})

test('ticket handles are bound to both canvas and account', async () => {
  const tickets = createCollaborationTickets()
  const handle = tickets.issue('cloud-ticket', '9', '42', new Date(Date.now() + 30000).toISOString())
  assert.throws(() => tickets.consume(handle, '10', '42'))
  assert.throws(() => tickets.consume(handle, '9', '42'))
  const another = tickets.issue('cloud-ticket', '9', '42', new Date(Date.now() + 30000).toISOString())
  assert.throws(() => tickets.consume(another, '9', '43'))
})

test('Host keeps an editor online with the server-bound identity and forwards acknowledgements', async () => {
  const identity = { sessionId: 'session-1', sessionEpoch: '4', connectionId: 'conn-1' }
  const f = await fixture(identity)
  try {
    const opened = once(f.remote, 'open')
    f.socket.send(JSON.stringify({ canvasId: '9', actorUserId: '42', ticket: f.handle }))
    await opened
    const ready = once(f.socket, 'message')
    f.remote.emit('message', Buffer.from(JSON.stringify({ type: 'room.ready', canvasId: '9', payload: { latestCommittedVersion: '3' } })), false)
    await ready
    const [frame] = await once(f.remote, 'sent')
    const heartbeat = JSON.parse(frame)
    assert.deepEqual({ ...heartbeat, requestId: '<uuid>' }, { type: 'heartbeat', canvasId: '9', requestId: '<uuid>', ...identity, payload: {} })
    const acknowledged = once(f.socket, 'message')
    f.remote.emit('message', Buffer.from(JSON.stringify({ type: 'heartbeat.ack', canvasId: '9', requestId: heartbeat.requestId, code: 'OK', payload: { latestCommittedVersion: '3' } })), false)
    assert.equal(JSON.parse((await acknowledged)[0]).requestId, heartbeat.requestId)
    const [next] = await once(f.remote, 'sent')
    assert.notEqual(JSON.parse(next).requestId, heartbeat.requestId)
  } finally { await f.close() }
})

test('Host closes both sockets when the heartbeat acknowledgement does not arrive', async () => {
  const f = await fixture()
  try {
    const opened = once(f.remote, 'open')
    f.socket.send(JSON.stringify({ canvasId: '9', actorUserId: '42', ticket: f.handle }))
    await opened
    const ready = once(f.socket, 'message')
    f.remote.emit('message', Buffer.from(JSON.stringify({ type: 'room.ready', canvasId: '9', payload: { latestCommittedVersion: '3' } })), false)
    await ready
    const [frame] = await once(f.remote, 'sent')
    const heartbeat = JSON.parse(frame)
    assert.equal(heartbeat.type, 'heartbeat')
    assert.equal('sessionId' in heartbeat, false)
    const closed = once(f.socket, 'close')
    // An unrelated acknowledgement cannot satisfy the Host's heartbeat.
    f.remote.emit('message', Buffer.from(JSON.stringify({ type: 'heartbeat.ack', canvasId: '9', requestId: 'other', code: 'OK', payload: {} })), false)
    await closed
    assert.equal(f.remote.readyState, WebSocket.CLOSED)
  } finally { await f.close() }
})

test('a rejected Host heartbeat is forwarded and closes the connection', async () => {
  const f = await fixture({ sessionId: 'session-1', sessionEpoch: '4', connectionId: 'conn-1' })
  try {
    const opened = once(f.remote, 'open')
    f.socket.send(JSON.stringify({ canvasId: '9', actorUserId: '42', ticket: f.handle }))
    await opened
    const ready = once(f.socket, 'message')
    f.remote.emit('message', Buffer.from(JSON.stringify({ type: 'room.ready', canvasId: '9', payload: { latestCommittedVersion: '3' } })), false)
    await ready
    const [frame] = await once(f.remote, 'sent')
    const acknowledgement = once(f.socket, 'message')
    const closed = once(f.socket, 'close')
    f.remote.emit('message', Buffer.from(JSON.stringify({ type: 'heartbeat.ack', canvasId: '9', requestId: JSON.parse(frame).requestId, code: 'SESSION_EXPIRED', error: { message: 'expired' } })), false)
    assert.equal(JSON.parse((await acknowledgement)[0]).code, 'SESSION_EXPIRED')
    await closed
    assert.equal(f.remote.readyState, WebSocket.CLOSED)
  } finally { await f.close() }
})

test('Host times out an open upstream that never announces room readiness', async () => {
  const f = await fixture()
  try {
    const opened = once(f.remote, 'open')
    f.socket.send(JSON.stringify({ canvasId: '9', actorUserId: '42', ticket: f.handle }))
    await opened
    await once(f.socket, 'close', { signal: AbortSignal.timeout(12000) })
    assert.equal(f.remote.readyState, WebSocket.CLOSED)
    assert.deepEqual(f.remote.sent, [])
  } finally { await f.close() }
})
