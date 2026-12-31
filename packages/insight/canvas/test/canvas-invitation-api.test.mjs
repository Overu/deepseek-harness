import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'
import { previewInvitation } from '../src/client/canvas-invitation-api.ts'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const link = { token: 'invite.123', environment: 'test' }
const signal = () => new AbortController().signal
const data = { canvasId: '2873', canvasName: '画布', inviterDisplayName: '拥有者', relationship: 'PENDING',
  quotaReady: false, expiresAt: '2030-01-01T00:00:00Z', permission: 'EDITOR', canExecute: true, canBackup: true }
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
function fixture(preview = data, action = { canvasId: '2873' }) {
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push([url, options])
    if (url.endsWith('/identity')) return json({ userId: '7', environment: 'test' })
    if (url.endsWith('/preview')) return json({ code: 'OK', data: preview })
    return json({ code: 'OK', data: action })
  }
  return calls
}

test('preview sends only the token to the bound account and accepts the same canvas', async () => {
  const calls = fixture()
  const invite = await previewInvitation(link, signal())
  assert.equal(invite.canvasId, '2873')
  assert.equal(invite.canvasName, '画布')
  assert.equal(await invite.accept(signal()), '2873')
  const requests = calls.filter(([url]) => !url.endsWith('/identity'))
  assert.equal(requests.length, 2)
  for (const [url, options] of requests) {
    assert.doesNotMatch(url, /invite\.123/)
    assert.equal(options.body, '{"token":"invite.123"}')
    assert.equal(options.headers['x-canvas-actor'], '7')
    assert.equal(options.headers['x-canvas-environment'], 'test')
  }
  assert.equal(JSON.stringify(invite).includes(link.token), false)
})

test('an owner or ready member enters without an accept mutation', async () => {
  for (const relationship of ['OWNER', 'MEMBER']) {
    const calls = fixture({ ...data, relationship, quotaReady: true })
    const invite = await previewInvitation(link, signal())
    assert.equal(await invite.accept(signal()), '2873')
    assert.equal(calls.filter(([url]) => url.endsWith('/accept')).length, 0)
  }
})

test('an existing member with unfinished quota must accept again', async () => {
  const calls = fixture({ ...data, relationship: 'MEMBER', quotaReady: false })
  await (await previewInvitation(link, signal())).accept(signal())
  assert.equal(calls.filter(([url]) => url.endsWith('/accept')).length, 1)
})

test('decline is explicit and does not accept', async () => {
  const calls = fixture(data, { declined: true })
  await (await previewInvitation(link, signal())).decline(signal())
  assert.equal(calls.filter(([url]) => url.endsWith('/decline')).length, 1)
  assert.equal(calls.filter(([url]) => url.endsWith('/accept')).length, 0)
})

test('does not send an invitation to a different environment', async () => {
  const calls = fixture()
  await assert.rejects(previewInvitation({ ...link, environment: 'production' }, signal()), { code: 'environment' })
  assert.equal(calls.length, 1)
})

test('refuses an unsafe token or malformed preview', async () => {
  fixture({ ...data, canvasId: '90071992547409930000000' })
  await assert.rejects(previewInvitation(link, signal()), { code: 'unavailable' })
  await assert.rejects(previewInvitation({ ...link, token: 'bad token' }, signal()), { code: 'invalid' })
})

test('mismatched accepted canvas is not opened and cannot be resubmitted', async () => {
  const calls = fixture(data, { canvasId: '999' })
  const invite = await previewInvitation(link, signal())
  await assert.rejects(invite.accept(signal()), { code: 'unknown' })
  await assert.rejects(invite.accept(signal()), { code: 'unknown' })
  assert.equal(calls.filter(([url]) => url.endsWith('/accept')).length, 1)
})

test('lost mutation response blocks duplicate acceptance', async () => {
  const calls = fixture()
  const fetcher = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/accept')) { calls.push([url, options]); throw new Error('network') }
    return fetcher(url, options)
  }
  const invite = await previewInvitation(link, signal())
  await assert.rejects(invite.accept(signal()), { code: 'unknown' })
  await assert.rejects(invite.accept(signal()), { code: 'unknown' })
  assert.equal(calls.filter(([url]) => url.endsWith('/accept')).length, 1)
})

test('account changes before acceptance prevent mutation', async () => {
  fixture()
  const invite = await previewInvitation(link, signal())
  let sent = false
  globalThis.fetch = async url => {
    if (url.endsWith('/identity')) return json({ userId: '8', environment: 'test' })
    sent = true
    throw new Error('unexpected')
  }
  await assert.rejects(invite.accept(signal()), { code: 'account' })
  assert.equal(sent, false)
})

test('accepts a missing inviter and refuses decline for an existing member', async () => {
  const calls = fixture({ ...data, inviterDisplayName: null, relationship: 'MEMBER' })
  const invite = await previewInvitation(link, signal())
  assert.equal(invite.inviterDisplayName, undefined)
  await assert.rejects(invite.decline(signal()), { code: 'invalid' })
  assert.equal(calls.some(([url]) => url.endsWith('/decline')), false)
})
