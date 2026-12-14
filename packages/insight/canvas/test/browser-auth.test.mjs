import { Context } from '@deepseek-ai/cordis'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import assert from 'node:assert/strict'
import { EventEmitter, getEventListeners } from 'node:events'
import test from 'node:test'
import { browserRejection } from '../src/host/browser-auth.ts'
import { admitBrowser } from './fixtures/browser-admission.mjs'

function response() {
  return Object.assign(new EventEmitter(), {
    destroyed: false,
    destroy() { this.destroyed = true; this.emit('close') },
  })
}

test('canvas admission preserves Connection source, credential and availability rejections', () => {
  const request = { headers: { origin: 'https://example.test' }, url: '/desktop-canvas/view?id=2873' }
  for (const rejection of [401, 403, 503]) {
    assert.equal(browserRejection({ admit(value) { assert.equal(value, request); return { rejection } } }, request), rejection)
  }
  assert.equal(browserRejection({ admit: () => ({ peer: { principal: { kind: 'guest' }, signal: new AbortController().signal } }) }, request), 403)
})

test('revoking an admitted Peer closes its canvas response and removes its listener', () => {
  const peer = new AbortController(), connection = { admit: admitBrowser(undefined, peer.signal) }, res = response()
  assert.equal(browserRejection(connection, {}, res), undefined)
  assert.equal(getEventListeners(peer.signal, 'abort').length, 1)
  peer.abort()
  assert.equal(res.destroyed, true)
  assert.equal(getEventListeners(peer.signal, 'abort').length, 0)
  assert.equal(browserRejection(connection, {}), 401)
})

test('finished or disconnected responses cannot retain Peer listeners', () => {
  for (const event of ['finish', 'close']) {
    const peer = new AbortController(), res = response()
    assert.equal(browserRejection({ admit: admitBrowser(undefined, peer.signal) }, {}, res), undefined)
    res.emit(event)
    assert.equal(getEventListeners(peer.signal, 'abort').length, 0)
    peer.abort()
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
  assert.equal(browserRejection(connection, { ...request, headers: { ...headers, authorization: 'invalid' } }), 401)
  assert.equal(browserRejection(connection, { ...request, headers: { ...headers, host: 'attacker.example' } }), 403)
  assert.equal(browserRejection(connection, { ...request, headers: { ...headers, origin: 'https://attacker.example' } }), 403)
  const res = response()
  assert.equal(browserRejection(connection, request, res), undefined)
  await peer.dispose()
  assert.equal(res.destroyed, true)
  assert.equal(browserRejection(connection, request), 401)
})
