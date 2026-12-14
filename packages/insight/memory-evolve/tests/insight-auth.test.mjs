import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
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

function context(admission) {
  return { get: () => ({ admit: () => admission }) }
}

test('allows a request admitted by the DSH connection service', () => {
  const res = response()
  const allowed = authorizeMemoryRequest(context({ peer: { principal: { kind: 'owner' }, signal: new AbortController().signal } }), {}, res)
  assert.equal(allowed, true)
  assert.equal(res.status, undefined)
  assert.equal(res.ended, false)
  res.end()
})

test('writes the source or authentication rejection before ending the response', () => {
  for (const status of [401, 403, 503]) {
    const res = response()
    assert.equal(authorizeMemoryRequest(context({ rejection: status }), {}, res), false)
    assert.equal(res.status, status)
    assert.equal(res.ended, true)
  }
})

test('rejects when the connection service is unavailable', () => {
  const res = response()
  assert.equal(authorizeMemoryRequest({ get: () => undefined }, {}, res), false)
  assert.equal(res.status, 503)
  assert.equal(res.ended, true)
})

test('revoking a Peer closes admitted responses and rejects later requests', () => {
  const peer = new AbortController(), ctx = context({ peer: { principal: { kind: 'owner' }, signal: peer.signal } }), res = response()
  assert.equal(authorizeMemoryRequest(ctx, {}, res), true)
  peer.abort()
  assert.equal(res.destroyed, true)
  const later = response()
  assert.equal(authorizeMemoryRequest(ctx, {}, later), false)
  assert.equal(later.status, 401)
})

test('finishing a response removes its Peer listener', () => {
  const peer = new AbortController(), res = response()
  assert.equal(authorizeMemoryRequest(context({ peer: { principal: { kind: 'owner' }, signal: peer.signal } }), {}, res), true)
  res.end()
  peer.abort()
  assert.equal(res.destroyed, false)
})


test('an authenticated non-owner Peer cannot access account Memory state', () => {
  const res = response()
  assert.equal(authorizeMemoryRequest(context({ peer: {
    principal: { kind: 'guest' }, signal: new AbortController().signal,
  } }), {}, res), false)
  assert.equal(res.status, 403)
})
