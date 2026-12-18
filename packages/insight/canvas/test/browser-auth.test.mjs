import { Context } from '@deepseek-ai/cordis'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import assert from 'node:assert/strict'
import { EventEmitter, getEventListeners } from 'node:events'
import test from 'node:test'
import { browserRejection } from '../src/host/browser-auth.ts'

function response() {
  return Object.assign(new EventEmitter(), {
    destroyed: false,
    destroy() { this.destroyed = true; this.emit('close') },
  })
}

test('canvas requires a live owner Peer', () => {
  assert.equal(browserRejection(undefined), 401)
  assert.equal(browserRejection({ principal: { kind: 'guest' }, signal: new AbortController().signal }), 403)
})

test('revoking an admitted Peer closes its canvas response and removes its listener', () => {
  const lifetime = new AbortController(), peer = { principal: { kind: 'owner' }, signal: lifetime.signal }, res = response()
  assert.equal(browserRejection(peer, res), undefined)
  assert.equal(getEventListeners(peer.signal, 'abort').length, 1)
  lifetime.abort()
  assert.equal(res.destroyed, true)
  assert.equal(getEventListeners(peer.signal, 'abort').length, 0)
  assert.equal(browserRejection(peer), 401)
})

test('finished or disconnected responses cannot retain Peer listeners', () => {
  for (const event of ['finish', 'close']) {
    const lifetime = new AbortController(), peer = { principal: { kind: 'owner' }, signal: lifetime.signal }, res = response()
    assert.equal(browserRejection(peer, res), undefined)
    res.emit(event)
    assert.equal(getEventListeners(peer.signal, 'abort').length, 0)
    lifetime.abort()
    assert.equal(res.destroyed, false)
  }
})


test('real Connection admission binds Canvas access to trusted sources and the credential Peer lifetime', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const authentication = new ConnectionAuthentication(ctx)
  const connection = new HostConnectionService(ctx, [])
  const peer = connection.createPeer({ principal: { kind: 'owner' } })
  await authentication.register({ authenticate: request => request.headers.authorization === 'canvas-fixture' ? peer : undefined })
  const headers = { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080', authorization: 'canvas-fixture' }
  const request = { method: 'GET', url: '/desktop-canvas/view?id=2873', headers }
  assert.equal(connection.admit({ ...request, headers: { ...headers, authorization: 'invalid' } }).rejection, 401)
  assert.equal(connection.admit({ ...request, headers: { ...headers, host: 'attacker.example' } }).rejection, 403)
  assert.equal(connection.admit({ ...request, headers: { ...headers, origin: 'https://attacker.example' } }).rejection, 403)
  const res = response()
  assert.equal(browserRejection(connection.admit(request).peer, res), undefined)
  await peer.dispose()
  assert.equal(res.destroyed, true)
  assert.equal(browserRejection(connection.admit(request).peer), 401)
})
