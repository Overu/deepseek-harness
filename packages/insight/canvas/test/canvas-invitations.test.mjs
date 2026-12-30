import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { canvasInvitationLink, createCanvasInvitations } from '../src/client/canvas-invitations.ts'
import { splitInvitationPaste } from '../src/client/canvas-invitation-entry.ts'
import { InvitationError } from '../src/client/canvas-invitation-api.ts'

const prefix = 'https://dynsight.insight-aigc.com/canvas-invite'
const url = prefix + '#token=example.a1-B'
const id = '9007199254740993'
const details = { canvasId: id, canvasName: 'Board', relationship: 'PENDING', permission: 'EDITOR',
  expiresAt: '2035-01-01T00:00:00Z', canExecute: true, canBackup: true }

test('only claims invitation pages on the production and test hosts', () => {
  assert.deepEqual(canvasInvitationLink(url), { environment: 'production', token: 'example.a1-B' })
  for (const equivalent of [url.replace('dynsight.insight-aigc.com', 'www.dynsight.net'),
    url.replace('https:', 'HTTPS:'), url.replace('.com', '.com:0443'),
    url.replace('/canvas-invite', '/landing/../canvas-invite')]) {
    assert.deepEqual(canvasInvitationLink(equivalent), canvasInvitationLink(url))
    assert.equal(splitInvitationPaste('邀请 ' + equivalent).address, equivalent)
  }
  for (const host of ['www-test.dynsight.net', 'dynsight-test.insight-aigc.com']) {
    assert.equal(canvasInvitationLink('https://' + host + '/canvas-invite#token=t1').environment, 'test')
  }
  for (const invalid of [prefix, prefix + '?token=bad', url + '&token=two', prefix + '#token=' + 't'.repeat(257)])
    assert.equal(canvasInvitationLink(invalid), null)
  for (const other of [url.replace('https:', 'http:'), url.replace('.com', '.com.attacker.test'),
    'https://www.dynsight.net.attacker.test/canvas-invite#token=t1', 'https://dynsight.net/canvas-invite#token=t1',
    url.replace('dynsight.', 'attacker@dynsight.'), url.replace('invite', 'invite-extra'), 'dsh-resource://canvas/123'])
    assert.equal(canvasInvitationLink(other), undefined)
  assert.deepEqual(splitInvitationPaste('请在' + url + '添加节点'), { address: url, remaining: '请在添加节点' })
  assert.deepEqual(splitInvitationPaste(' 打开 ' + url + '，请保留正文'), { address: url, remaining: ' 打开 ，请保留正文' })
  assert.deepEqual(splitInvitationPaste(' \n' + url + '\n'), { address: url, remaining: '' })
  assert.equal(splitInvitationPaste('https://example.test/canvas-invite#token=a'), undefined)
})

function fixture(overrides = {}) {
  const trace = []
  let session = 's1'
  const invitations = createCanvasInvitations({
    session: () => session, open: address => trace.push(address),
    reference: canvasId => { trace.push(['quote', canvasId]); return true },
    preview: async () => {
      trace.push('preview')
      return { ...details, accept: async () => { trace.push('accept'); return id }, decline: async () => { trace.push('decline') } }
    }, ...overrides,
  })
  return { invitations, trace, switch: () => { session = 's2'; invitations.sessionChanged() } }
}

test('waits for a single explicit acceptance and opens only a local canvas address', async () => {
  const { invitations, trace } = fixture()
  assert.equal(invitations.route('s1', url), true)
  invitations.route('s1', url)
  await tick()
  assert.deepEqual(trace, ['preview'])
  assert.equal(invitations.getSnapshot().phase, 'ready')
  assert.doesNotMatch(JSON.stringify(invitations.getSnapshot()), /token|example\.a1/)
  await Promise.all([invitations.respond('accept'), invitations.respond('accept')])
  assert.deepEqual(trace, ['preview', 'accept', 'dsh-resource://canvas/' + id, ['quote', id]])
  assert.equal(invitations.getSnapshot(), undefined)
})

test('closing leaves membership alone, declining does not open the canvas', async () => {
  const { invitations, trace } = fixture()
  invitations.route('s1', url)
  await tick()
  invitations.close()
  assert.deepEqual(trace, ['preview'])
  invitations.route('s1', url)
  await tick()
  await invitations.respond('decline')
  assert.deepEqual(trace, ['preview', 'preview', 'decline'])
})

test('does not navigate after the originating conversation changes during acceptance', async () => {
  let finish
  const f = fixture({ preview: async () => ({ ...details, accept: () => new Promise(resolve => { finish = resolve }) }) })
  f.invitations.route('s1', url)
  await tick()
  const accepting = f.invitations.respond('accept')
  f.switch()
  finish(id)
  await accepting
  assert.deepEqual(f.trace, [])
  assert.equal(f.invitations.getSnapshot(), undefined)
})

test('a replaced invitation cannot publish its delayed preview and unknown acceptance only retries a read', async () => {
  let finish, count = 0
  const { invitations } = fixture({ preview: async ({ token }) => {
    if (token === 'slow') return new Promise(resolve => { finish = resolve })
    return { ...details, accept: async () => { count++; throw new InvitationError('unknown') } }
  } })
  invitations.route('s1', prefix + '#token=slow')
  invitations.route('s1', url)
  finish({ ...details, canvasName: 'Old' })
  await tick()
  assert.equal(invitations.getSnapshot().details.canvasName, 'Board')
  await invitations.respond('accept')
  assert.equal(invitations.getSnapshot().reason, 'unknown')
  invitations.retry()
  await tick()
  assert.equal(invitations.getSnapshot().phase, 'ready')
  assert.equal(count, 1)
})

test('a blocked composer reports that the canvas opened without a draft reference', async () => {
  for (const reference of [() => false, () => { throw new Error('disposed') }]) {
    const { invitations, trace } = fixture({ reference })
    invitations.route('s1', url)
    await tick()
    await invitations.respond('accept')
    assert.deepEqual(trace, ['preview', 'accept', 'dsh-resource://canvas/' + id])
    assert.deepEqual(invitations.getSnapshot(), { phase: 'error', reason: 'referenceFailed' })
  }
})

test('navigation failure and conversation switches during navigation leave the draft alone', async () => {
  for (const fail of [true, false]) {
    const f = fixture({ open() {
      if (fail) throw new Error('unavailable')
      f.switch()
    } })
    f.invitations.route('s1', url)
    await tick()
    await f.invitations.respond('accept')
    assert.deepEqual(f.trace, ['preview', 'accept'])
    assert.equal(f.invitations.getSnapshot()?.reason, fail ? 'openFailed' : undefined)
  }
})
