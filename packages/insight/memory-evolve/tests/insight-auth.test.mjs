import assert from 'node:assert/strict'
import { EventEmitter, getEventListeners } from 'node:events'
import test from 'node:test'
import { authorizeMemoryRequest } from '../src/host/insight-auth.js'

function response() {
  return Object.assign(new EventEmitter(), {
    status: undefined,
    ended: false,
    destroyed: false,
    writeHead(status) { this.status = status },
    end() { this.ended = true; this.emit('finish') },
    destroy() { this.destroyed = true; this.emit('close') },
  })
}

function owner(signal = new AbortController().signal) {
  return { principal: { kind: 'owner' }, signal }
}

test('allows the owner Peer admitted by WebServer', () => {
  const res = response()
  assert.equal(authorizeMemoryRequest(owner(), res), true)
  assert.equal(res.status, undefined)
  res.end()
})

test('rejects missing, revoked, and non-owner Peers', () => {
  const lifetime = new AbortController()
  lifetime.abort()
  for (const [peer, status] of [
    [undefined, 401], [owner(lifetime.signal), 401],
    [{ principal: { kind: 'guest' }, signal: new AbortController().signal }, 403],
  ]) {
    const res = response()
    assert.equal(authorizeMemoryRequest(peer, res), false)
    assert.equal(res.status, status)
    assert.equal(res.ended, true)
  }
})

test('revoking a Peer closes admitted responses and rejects later requests', () => {
  const lifetime = new AbortController(), peer = owner(lifetime.signal), res = response()
  assert.equal(authorizeMemoryRequest(peer, res), true)
  assert.equal(getEventListeners(lifetime.signal, 'abort').length, 1)
  lifetime.abort()
  assert.equal(res.destroyed, true)
  assert.equal(getEventListeners(lifetime.signal, 'abort').length, 0)
  const later = response()
  assert.equal(authorizeMemoryRequest(peer, later), false)
  assert.equal(later.status, 401)
})

test('finishing a response removes its Peer listener', () => {
  const lifetime = new AbortController(), res = response()
  assert.equal(authorizeMemoryRequest(owner(lifetime.signal), res), true)
  res.end()
  lifetime.abort()
  assert.equal(res.destroyed, false)
})
