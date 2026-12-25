import assert from 'node:assert/strict'
import test from 'node:test'
import { createCanvasApi } from '../canvas-app/src/collaboration/transport.ts'

const canvas = '9007199254740993'
const identity = { userId: '42', environment: 'test' }
const graph = { nodes: [{ id: 'n', type: 'text', data: { value: 'before', future: 123 }, position: { x: 0, y: 0 } }], edges: [], virtualNodes: [], virtualEdges: [] }
const snapshot = { canvasId: canvas, actorUserId: '42', ownerUserId: '42', name: 'test', isOwner: true,
  collaborationMode: 'COLLAB', collaborationVersion: '8', collaborationActive: true, writeProtocol: 'COLLAB',
  permissions: { canRead: true, canEdit: true, canExecute: true }, graph, nodeRevisions: { n: '5' }, edgeRevisions: {} }
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }) }

test('snapshot establishes desktop identity and preserves virtual graph, future data, and revisions', async () => {
  const old = globalThis.fetch, calls = []
  globalThis.fetch = async (url, options) => { calls.push([url, options]); return String(url).endsWith('/identity') ? json(identity) : json({ code: 'OK', data: snapshot }) }
  try {
    const api = createCanvasApi(canvas)
    assert.deepEqual(await api.read(), snapshot)
    assert.deepEqual(api.identity(), identity)
    assert.equal(calls[1][1].headers['x-canvas-actor'], '42')
    assert.equal(calls[1][1].credentials, 'same-origin')
  } finally { globalThis.fetch = old }
})

test('changed desktop identity and malformed graph stop subsequent reads', async () => {
  const old = globalThis.fetch
  let actor = identity, value = snapshot
  globalThis.fetch = async url => String(url).endsWith('/identity') ? json(actor) : json({ code: 'OK', data: value })
  try {
    const api = createCanvasApi(canvas)
    await api.read()
    actor = { ...identity, userId: '43' }
    await assert.rejects(api.read(), error => error.code === 'ACTOR_CHANGED')
    actor = identity
    value = { ...snapshot, graph: { ...graph, virtualEdges: [{ id: 'broken' }] } }
    await assert.rejects(api.read(), error => error.code === 'INVALID_PROTOCOL')
  } finally { globalThis.fetch = old }
})

test('structured lock errors and unknown command outcomes retain their meaning', async () => {
  const old = globalThis.fetch
  let reply = json({ code: 'NODE_LOCKED', message: 'locked', error: { retryable: false, details: { nodeId: 'n' } } }, 409)
  globalThis.fetch = async url => String(url).endsWith('/identity') ? json(identity) : String(url).includes('?projection=') ? json({ code: 'OK', data: { canvasId: canvas, collaborationActive: true, writeProtocol: 'COLLAB' } }) : reply
  try {
    const api = createCanvasApi(canvas)
    await api.readState()
    await assert.rejects(api.createSession({ clientId: 'c', requestId: 'r' }), error => error.code === 'NODE_LOCKED' && error.details.nodeId === 'n' && !error.retryable)
    reply = json({ code: 'OK', data: { commandId: 'q', status: 'NOT_FOUND', committedVersion: null, result: null } })
    assert.equal((await api.commandResult('q')).status, 'NOT_FOUND')
  } finally { globalThis.fetch = old }
})

test('presence and personal quota use the bound desktop actor and read-only requests', async () => {
  const old = globalThis.fetch, calls = []
  let value = { quotaMode: 'LIFETIME', limitPoints: 0, remainingPoints: 0 }
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith('/identity')) return json(identity)
    calls.push([url, options])
    return json({ code: 'OK', data: value })
  }
  try {
    const api = createCanvasApi(canvas)
    await api.ensureIdentity()
    await api.presence('82')
    assert.deepEqual(await api.quota(), { ...value, ownerPointsExhausted: false })
    assert.ok(calls[0][0].endsWith('/presence?cursor=82&limit=100'))
    assert.ok(calls[1][0].endsWith('/collaborators/42/quota'))
    for (const [, options] of calls) {
      assert.equal(options.method, 'GET')
      assert.equal(options.credentials, 'same-origin')
      assert.equal(options.headers['x-canvas-actor'], '42')
    }
    value = { ...value, remainingPoints: -1 }
    await assert.rejects(api.quota(), error => error.code === 'INVALID_PROTOCOL')
  } finally { globalThis.fetch = old }
})
