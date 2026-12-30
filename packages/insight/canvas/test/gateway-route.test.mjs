import { admitBrowser } from './fixtures/browser-admission.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import test from 'node:test'
import { gatewayHandler as createHandler } from '../src/host/gateway-route.ts'
import { withBrowserAdmission } from './fixtures/browser-admission.mjs'
const gatewayHandler = withBrowserAdmission(createHandler)
import { LoginRequiredError } from '../src/host/account-errors.ts'

const prefix = '/desktop-canvas/api/legacy'

function request(method, url, body = '', headers = {}) {
  return Object.assign(Readable.from(body ? [body] : []), { method, url, headers })
}

function response() {
  return Object.assign(new EventEmitter(), {
    status: undefined,
    headers: undefined,
    body: undefined,
    destroyed: false,
    writableEnded: false,
    writeHead(status, headers) { this.status = status; this.headers = headers },
    end(body) { this.body = body; this.writableEnded = true }
  })
}

function text(res) {
  return Buffer.isBuffer(res.body) ? res.body.toString('utf8') : String(res.body)
}

test('gateway authenticates before reading a request or obtaining credentials', async () => {
  let read = false
  let token = false
  let upstream = false
  const req = request('POST', `${prefix}/game-ai-editor-center/api/canvas/get`, '', { 'content-type': 'application/json' })
  req[Symbol.asyncIterator] = async function* () { read = true; yield '{}' }
  const res = response()
  await gatewayHandler(
    { admit: admitBrowser(() => 401) },
    async () => { token = true; return 'token' },
    async () => { upstream = true; return new Response('{}') }
  )(req, res)
  assert.equal(res.status, 401)
  assert.equal(read, false)
  assert.equal(token, false)
  assert.equal(upstream, false)
})

test('gateway rejects unsupported methods and unsafe paths before obtaining a token', async () => {
  let token = false
  const handler = gatewayHandler(
    { admit: admitBrowser(() => undefined) },
    async () => { token = true; return 'token' },
    async () => { throw new Error('unexpected upstream request') }
  )
  for (const [method, url, headers, status] of [
    ['DELETE', `${prefix}/game-ai-editor-center/api/canvas/get`, {}, 405],
    ['POST', `${prefix}/user-server/deregister`, {}, 404],
    ['GET', `${prefix}/user-server/getUserDetail`, {}, 404],
    ['POST', `${prefix}/game-ai-editor-center/api/canvas/%2Fdelete`, {}, 404],
    ['POST', `${prefix}/game-ai-editor-center/api/canvas/../canvas/get`, {}, 404],
    ['POST', `${prefix}/game-ai-editor-center/api/canvas/%2e%2e/canvas/get`, {}, 404],
    ['POST', `${prefix}/game-ai-editor-center/api/canvas/get?token=forged`, {}, 400],
    ['POST', `${prefix}/game-ai-editor-center/api/canvas/get`, { 'content-type': 'text/plain' }, 415],
    ['POST', `${prefix}/game-ai-editor-center/api/canvas/get`, { 'content-length': '20000001' }, 413]
  ]) {
    const res = response()
    await handler(request(method, url, '{}', headers), res)
    assert.equal(res.status, status, url)
  }
  assert.equal(token, false)
})

test('membership writes use only the documented paths and the current desktop identity', async () => {
  const calls = []
  const handler = gatewayHandler({ admit: admitBrowser(() => undefined) }, async () => 'current-token',
    async (url, init) => { calls.push({ url, init }); return new Response('{"code":"OK","data":{"removed":true}}', { headers: { 'content-type': 'application/json' } }) },
    async () => ({ userId: '7', environment: 'test' }))
  const base = `${prefix}/game-ai-editor-center/api/v2/canvases/2873/collaborators`
  for (const [method, url, actor, expected] of [
    ['DELETE', `${base}/8`, '7', 200], ['PATCH', `${base}/8/quota`, '7', 200],
    ['DELETE', `${base}/8`, '9', 403], ['PATCH', `${base}/8/quota`, undefined, 403],
    ['DELETE', `${base}/me`, '7', 200], ['DELETE', `${base}/8/quota`, '7', 405],
    ['PATCH', `${base}/8`, '7', 405],
  ]) {
    const res = response()
    await handler(request(method, url, '{}', { 'content-type': 'application/json', ...(actor ? { 'x-canvas-actor': actor } : {}) }), res)
    assert.equal(res.status, expected, `${method} ${url}`)
  }
  assert.deepEqual(calls.map(call => call.init.method), ['DELETE', 'PATCH', 'DELETE'])
})

test('document parsing only forwards its exact POST endpoint for the bound desktop account', async () => {
  const calls = []
  const handler = gatewayHandler({ admit: admitBrowser(() => undefined) }, async () => 'current-token',
    async (url, init) => { calls.push({ url, init }); return new Response('{"code":"SUCCESS","data":{"format":"markdown","markdown":"text"}}', { headers: { 'content-type': 'application/json' } }) },
    async () => ({ userId: '7', environment: 'test' }))
  const base = `${prefix}/document-parser-server/api/documents/parse`
  for (const [method, url, actor, expected] of [
    ['POST', base, '7', 200], ['POST', base, '9', 403], ['POST', base, undefined, 403],
    ['GET', base, '7', 405], ['POST', `${base}?other=1`, '7', 405],
    ['POST', `${base}/extra`, '7', 404], ['POST', `${prefix}/document-parser-server/api/documents/delete`, '7', 404],
  ]) {
    const res = response()
    await handler(request(method, url, '{"oss_url":"https://example.test/file"}', { 'content-type': 'application/json', ...(actor ? { 'x-canvas-actor': actor } : {}) }), res)
    assert.equal(res.status, expected, `${method} ${url}`)
  }
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.body.toString('utf8'), '{"oss_url":"https://example.test/file"}')
})

test('gateway forwards exact JSON and query with the current desktop Token', async () => {
  const calls = []
  const raw = JSON.stringify({ code: 'SUCCESS', data: { data: JSON.stringify({ nodes: [], edges: [] }) } })
  const handler = gatewayHandler(
    { admit: admitBrowser(() => undefined) },
    async () => 'current-token',
    async (url, init) => {
      calls.push({ url, init })
      return new Response(raw, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } })
    }
  )
  const res = response()
  const body = '{"id":"2873"}'
  await handler(request('POST', `${prefix}/game-ai-editor-center/api/canvas/get?source=desktop`, body,
    { 'content-type': 'application/json', token: 'forged' }), res)
  assert.equal(res.status, 200)
  assert.equal(text(res), raw)
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://gapi-test.insight-aigc.com/game-ai-editor-center/api/canvas/get?source=desktop')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers.token, 'current-token')
  assert.equal(calls[0].init.headers['x-insight-biz-line'], undefined)
  assert.equal(calls[0].init.headers.origin, 'https://dynsight-test.insight-aigc.com')
  assert.equal(calls[0].init.redirect, 'error')
  assert.equal(calls[0].init.body.toString('utf8'), body)
})

test('gateway forwards canvas business APIs without per-endpoint registration', async () => {
  const calls = []
  let tokenLookups = 0
  const raw = '{"code":"SUCCESS","data":{"dataList":[],"total":0}}'
  const handler = gatewayHandler(
    { admit: admitBrowser(() => undefined) },
    async () => { tokenLookups += 1; return 'current-token' },
    async (url, init) => {
      calls.push({ url, init })
      return new Response(raw, { status: 200, headers: { 'content-type': 'application/json' } })
    }
  )
  const listBody = JSON.stringify({ type: 1, pageSize: 15, pageIndex: 1, isPublic: 0, isDesc: 1 })
  for (const [method, path, body] of [
    ['GET', '/material-server/asset/getLabelTree', ''],
    ['POST', '/material-server/asset/aggregateQuery', listBody],
    ['POST', '/material-server/asset/deleteAsset', '{}'],
    ['POST', '/game-ai-editor-center/workflow-tool/getImgPose', '{}'],
    ['POST', '/order-server/api/cost/externalTask', '{}'],
    ['POST', '/account-service/api/account/balance', '{}'],
    ['POST', '/game-ai-editor-center/api/canvas/share', '{"canvasId":"2873","canvasData":"{}","canvasName":"测试画布","thumbnailUrl":""}'],
    ['PUT', '/game-ai-editor-center/api/editor', '{}']
  ]) {
    const res = response()
    await handler(request(method, `${prefix}${path}`, body), res)
    assert.equal(res.status, 200, `${method} ${path}`)
    assert.equal(text(res), raw)
  }
  assert.deepEqual(calls.map(call => call.url), [
    'https://gapi-test.insight-aigc.com/material-server/asset/getLabelTree',
    'https://gapi-test.insight-aigc.com/material-server/asset/aggregateQuery',
    'https://gapi-test.insight-aigc.com/material-server/asset/deleteAsset',
    'https://gapi-test.insight-aigc.com/game-ai-editor-center/workflow-tool/getImgPose',
    'https://gapi-test.insight-aigc.com/order-server/api/cost/externalTask',
    'https://gapi-test.insight-aigc.com/account-service/api/account/balance',
    'https://gapi-test.insight-aigc.com/game-ai-editor-center/api/canvas/share',
    'https://gapi-test.insight-aigc.com/game-ai-editor-center/api/editor'
  ])
  assert.deepEqual(calls.map(call => call.init.method), ['GET', 'POST', 'POST', 'POST', 'POST', 'POST', 'POST', 'PUT'])
  assert.equal(calls[1].init.body.toString('utf8'), listBody)
  assert.match(calls[6].init.body.toString('utf8'), /"canvasId":"2873"/)
  assert.ok(calls.every(call => call.init.headers.token === 'current-token'))
  assert.equal(tokenLookups, 8)
})

test('gateway uses the fixed production host and preserves a JSON conflict response', async () => {
  const previous = process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT
  process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT = 'production'
  const calls = []
  try {
    const raw = '{"code":"VERSION_CONFLICT","msg":"版本冲突"}'
    const handler = gatewayHandler(
      { admit: admitBrowser(() => undefined) },
      async () => 'current-token',
      async (url, init) => {
        calls.push({ url, init })
        return new Response(raw, { status: 409, headers: { 'content-type': 'application/json' } })
      }
    )
    const res = response()
    await handler(request('POST', `${prefix}/game-ai-editor-center/api/canvas/saveOrUpdate`, '{}'), res)
    assert.equal(res.status, 409)
    assert.equal(text(res), raw)
    assert.equal(calls[0].url, 'https://gapi-dsh.idealead.com/game-ai-editor-center/api/canvas/saveOrUpdate')
    assert.equal(calls[0].init.headers.origin, 'https://dynsight.insight-aigc.com')
  } finally {
    if (previous === undefined) delete process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT
    else process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT = previous
  }
})

test('gateway maps missing desktop login, timeout and non-JSON upstream errors', async () => {
  const url = `${prefix}/game-ai-editor-center/api/canvas/get`
  let upstream = false
  const missing = response()
  await gatewayHandler(
    { admit: admitBrowser(() => undefined) },
    async () => { throw new LoginRequiredError('login required') },
    async () => { upstream = true; return new Response('{}') }
  )(request('POST', url), missing)
  assert.equal(missing.status, 401)
  assert.equal(upstream, false)

  const timedOut = response()
  await gatewayHandler(
    { admit: admitBrowser(() => undefined) },
    async () => 'token',
    async () => { throw new DOMException('timed out', 'TimeoutError') }
  )(request('POST', url), timedOut)
  assert.equal(timedOut.status, 504)

  const nonJson = response()
  await gatewayHandler(
    { admit: admitBrowser(() => undefined) },
    async () => 'token',
    async () => new Response('<html>upstream error</html>', { status: 403, headers: { 'content-type': 'text/html' } })
  )(request('POST', url), nonJson)
  assert.equal(nonJson.status, 403)
  assert.doesNotMatch(text(nonJson), /upstream error/)
})

test('gateway rejects an oversized upstream response before reading its body', async () => {
  const res = response()
  await gatewayHandler(
    { admit: admitBrowser(() => undefined) },
    async () => 'token',
    async () => new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json', 'content-length': '30000001' }
    })
  )(request('POST', `${prefix}/game-ai-editor-center/api/canvas/get`), res)
  assert.equal(res.status, 502)
  assert.match(text(res), /响应过大/)
})

test('gateway aborts the upstream request when the browser closes', async () => {
  const res = response()
  let signal
  const pending = gatewayHandler(
    { admit: admitBrowser(() => undefined) },
    async () => 'token',
    async (_url, init) => {
      signal = init.signal
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      throw new Error('unreachable')
    }
  )(request('POST', `${prefix}/game-ai-editor-center/api/canvas/get`), res)
  await new Promise(resolve => setImmediate(resolve))
  res.emit('close')
  await pending
  assert.equal(signal.aborted, true)
  assert.equal(res.status, undefined)
})

test('manual upload resolves each desktop account and replaces iframe user IDs without losing Long precision', async () => {
  const calls = []
  let tokenLookups = 0
  const ids = { 'account-1': '9223372036854775807', 'account-2': '104' }
  const handler = gatewayHandler(
    { admit: admitBrowser(() => undefined) },
    async () => `account-${++tokenLookups}`,
    async (url, init) => {
      calls.push({ url, init })
      const id = ids[init.headers.token]
      return new Response(url.endsWith('/getUserDetail')
        ? `{"code":0,"data":{"id":${id}}}`
        : `{"code":"SUCCESS","data":{"userId":${id},"securityToken":"sts-${id}"}}`)
    }
  )
  for (let i = 1; i <= 2; i++) {
    const res = response()
    const params = { fileName: 'voice.wav', libraryId: '1001', type: 1, ...(i === 1 ? { userId: 999 } : {}) }
    await handler(request('POST', `${prefix}/game-ai-editor-center/upload/sts/token`, JSON.stringify(params)), res)
    assert.equal(res.status, 200)
    const result = JSON.parse(text(res))
    assert.equal(String(result.data.userId), ids[`account-${i}`])
    assert.equal(result.data.securityToken, `sts-${ids[`account-${i}`]}`)
  }
  assert.equal(tokenLookups, 2)
  assert.equal(calls.length, 4)
  for (const [index, token] of [[0, 'account-1'], [2, 'account-2']]) {
    assert.equal(calls[index].url, 'https://gapi-test.insight-aigc.com/user-server/getUserDetail')
    assert.equal(calls[index].init.method, 'GET')
    assert.equal(calls[index + 1].url, 'https://gapi-test.insight-aigc.com/game-ai-editor-center/upload/sts/token')
    assert.equal(calls[index].init.headers.token, token)
    assert.equal(calls[index + 1].init.headers.token, token)
    assert.equal(calls[index + 1].init.body, `{"fileName":"voice.wav","libraryId":"1001","type":1,"userId":${ids[token]}}`)
  }
})

test('manual upload rejects malformed payloads and alternative methods before resolving identity', async () => {
  let tokens = 0
  const handler = gatewayHandler({ admit: admitBrowser(() => undefined) }, async () => { tokens++; return 'token' },
    async () => { throw new Error('unexpected request') })
  for (const [method, query, body, status] of [
    ['GET', '', '', 405], ['PUT', '', '{}', 405], ['POST', '?userId=999', '{}', 400],
    ...['{', 'null', '[]', '{}', '{"fileName":"","libraryId":"1001","type":1}',
      '{"fileName":"voice.wav","libraryId":"9999","type":1}'].map(body => ['POST', '', body, 400])
  ]) {
    const res = response()
    await handler(request(method, `${prefix}/game-ai-editor-center/upload/sts/token${query}`, body), res)
    assert.equal(res.status, status)
  }
  assert.equal(tokens, 0)
})

test('manual upload rejects missing login, identity failure and foreign STS credentials without leaking secrets', async () => {
  const payload = JSON.stringify({ fileName: 'voice.wav', libraryId: '1001', type: 1 })
  for (const scenario of ['missing-token', 'expired-identity', 'invalid-identity', 'foreign-sts', 'expired-sts']) {
    let calls = 0
    const res = response()
    const handler = gatewayHandler({ admit: admitBrowser(() => undefined) }, async () => {
      if (scenario === 'missing-token') throw new LoginRequiredError('private-token')
      return 'private-token'
    }, async url => {
      calls++
      if (url.endsWith('/getUserDetail')) {
        if (scenario === 'expired-identity') return new Response('private-token', { status: 401 })
        return Response.json({ code: 0, data: { id: scenario === 'invalid-identity' ? null : 103 } })
      }
      if (scenario === 'expired-sts') return Response.json({ code: 'USER_SESSION_EXPIRED', msg: 'private-token' })
      return Response.json({ code: 'SUCCESS', data: { userId: 999, accessKeySecret: 'private-secret' } })
    })
    await handler(request('POST', `${prefix}/game-ai-editor-center/upload/sts/token`, payload), res)
    assert.equal(res.status, scenario === 'foreign-sts' ? 502 : 401, scenario)
    assert.equal(calls, scenario === 'missing-token' ? 0 : ['foreign-sts', 'expired-sts'].includes(scenario) ? 2 : 1)
    assert.doesNotMatch(text(res), /private-/)
  }
})

test('collaboration gateway pins requests to the authenticated desktop account', async () => {
  let account = '42', dispatched = 0
  const profile = async () => ({ userId: account, environment: 'test' })
  const transport = async () => { dispatched++; return new Response(JSON.stringify({ code: 'OK', data: {} }), { headers: { 'content-type': 'application/json' } }) }
  const handler = createHandler(async () => 'token', transport, profile)
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const path = prefix + '/game-ai-editor-center/api/v2/canvases/9/commands'
  const send = async actor => { const res = response(); await handler(request('POST', path, '{}', { 'content-type': 'application/json', 'x-canvas-actor': actor }), res, peer); return res }
  assert.equal((await send('42')).status, 200)
  account = '43'
  assert.equal((await send('42')).status, 403)
  assert.equal(dispatched, 1)
})

test('personal handoff is forwarded only for the authenticated desktop account', async () => {
  const calls = []
  const handler = createHandler(async () => 'token', async (url, init) => {
    calls.push({ url, init })
    return Response.json({ code: 'OK', data: { closed: true, collaborationActive: false, writeProtocol: 'LEGACY' } })
  }, async () => ({ userId: '42', environment: 'test' }))
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const path = prefix + '/game-ai-editor-center/api/v2/canvases/9/sessions/return-to-personal'
  const body = JSON.stringify({ sessionId: 's', sessionEpoch: '1', connectionId: 'c', expectedCanvasVersion: '8', requestId: 'request' })
  const send = async actor => {
    const res = response()
    await handler(request('POST', path, body, { 'content-type': 'application/json', 'x-canvas-actor': actor, 'x-canvas-environment': 'test' }), res, peer)
    return res
  }
  assert.equal((await send('42')).status, 200)
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /\/canvases\/9\/sessions\/return-to-personal$/)
  assert.equal(calls[0].init.body.toString('utf8'), body)
  assert.equal((await send('43')).status, 403)
  assert.equal(calls.length, 1)
})

test('collaborative STS is bound to the active account across identity and credential requests', async () => {
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const payload = JSON.stringify({ fileName: 'voice.wav', libraryId: '1001', type: 1 })
  const headers = { 'content-type': 'application/json', 'x-canvas-actor': '42' }
  const path = `${prefix}/game-ai-editor-center/upload/sts/token`
  for (const scenario of ['valid', 'before', 'token', 'identity', 'after', 'foreign', 'environment', 'no-profile']) {
    let account = scenario === 'before' ? '43' : '42', calls = 0
    const profile = scenario === 'no-profile' ? undefined : async () => ({ userId: account, environment: scenario === 'environment' ? 'production' : 'test' })
    const transport = async url => {
      calls++
      if (url.endsWith('/getUserDetail')) {
        if (scenario === 'identity') account = '43'
        return Response.json({ code: 0, data: { id: scenario === 'foreign' ? 43 : 42 } })
      }
      if (scenario === 'after') account = '43'
      return Response.json({ code: 'SUCCESS', data: { userId: 42, securityToken: 'secret' } })
    }
    const handler = createHandler(async () => { if (scenario === 'token') account = '43'; return 'token' }, transport, profile)
    const res = response()
    await handler(request('POST', path, payload, headers), res, peer)
    assert.equal(res.status, scenario === 'valid' ? 200 : scenario === 'token' ? 401 : 403, scenario)
    assert.equal(calls, ['before', 'token', 'environment', 'no-profile'].includes(scenario) ? 0 : ['foreign', 'identity'].includes(scenario) ? 1 : 2, scenario)
    if (scenario !== 'valid') assert.doesNotMatch(text(res), /secret/)
  }
})

test('collaborative asset registration checks the actor before token issuance and after dispatch', async () => {
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const path = `${prefix}/game-ai-editor-center/upload/asset`
  const headers = { 'content-type': 'application/json', 'x-canvas-actor': '42' }
  for (const scenario of ['valid', 'before', 'token', 'after', 'environment', 'no-profile']) {
    let account = scenario === 'before' ? '43' : '42', calls = 0
    const profile = scenario === 'no-profile' ? undefined : async () => ({ userId: account, environment: scenario === 'environment' ? 'production' : 'test' })
    const handler = createHandler(async () => { if (scenario === 'token') account = '43'; return 'token' }, async () => {
      calls++
      if (scenario === 'after') account = '43'
      return Response.json({ code: 'SUCCESS', data: { assetId: 1 } })
    }, profile)
    const res = response()
    await handler(request('POST', path, '{}', headers), res, peer)
    assert.equal(res.status, scenario === 'valid' ? 200 : ['token', 'after'].includes(scenario) ? 502 : 403, scenario)
    assert.equal(calls, ['valid', 'after'].includes(scenario) ? 1 : 0, scenario)
    if (scenario === 'after') assert.match(text(res), /核对原操作/)
  }
})

test('account change after dispatch reports an unknown outcome', async () => {
  let account = '42'
  const profile = async () => ({ userId: account, environment: 'test' })
  const transport = async () => { account = '43'; return new Response(JSON.stringify({ code: 'OK', data: {} }), { headers: { 'content-type': 'application/json' } }) }
  const handler = createHandler(async () => 'token', transport, profile)
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const res = response()
  await handler(request('POST', prefix + '/game-ai-editor-center/api/v2/canvases/9/commands', '{}', { 'content-type': 'application/json', 'x-canvas-actor': '42' }), res, peer)
  assert.equal(res.status, 502)
})

test('collaboration tickets remain in the Host as one-use account-bound handles', async () => {
  const { createCollaborationTickets } = await import('../src/host/collaboration-tickets.ts')
  const tickets = createCollaborationTickets()
  const profile = async () => ({ userId: '42', environment: 'test' })
  const transport = async () => new Response(JSON.stringify({ code: 'OK', data: { actorUserId: '42', ticket: 'cloud-ticket', ticketExpiresAt: new Date(Date.now() + 30000).toISOString() } }), { headers: { 'content-type': 'application/json' } })
  const handler = createHandler(async () => 'token', transport, profile, tickets)
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const res = response()
  await handler(request('POST', prefix + '/game-ai-editor-center/api/v2/canvases/9/subscriptions', '{}', { 'content-type': 'application/json', 'x-canvas-actor': '42' }), res, peer)
  const handle = JSON.parse(text(res)).data.ticket
  assert.notEqual(handle, 'cloud-ticket')
  assert.deepEqual(tickets.consume(handle, '9', '42'), { ticket: 'cloud-ticket', identity: undefined })
  assert.throws(() => tickets.consume(handle, '9', '42'))
})

test('editing heartbeat identity is obtained from the service response', async () => {
  const { createCollaborationTickets } = await import('../src/host/collaboration-tickets.ts')
  const tickets = createCollaborationTickets()
  const identity = { sessionId: 'server-session', sessionEpoch: '4', connectionId: 'server-connection' }
  let data = { actorUserId: '42', ticket: 'cloud-ticket', ticketExpiresAt: new Date(Date.now() + 30000).toISOString(), ...identity }
  const transport = async () => new Response(JSON.stringify({ code: 'OK', data }), { headers: { 'content-type': 'application/json' } })
  const handler = createHandler(async () => 'token', transport, async () => ({ userId: '42', environment: 'test' }), tickets)
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const send = async () => {
    const res = response()
    await handler(request('POST', prefix + '/game-ai-editor-center/api/v2/canvases/9/sessions/resume', JSON.stringify({ sessionId: 'forged' }), { 'content-type': 'application/json', 'x-canvas-actor': '42' }), res, peer)
    return res
  }
  const res = await send()
  assert.equal(res.status, 200)
  assert.deepEqual(tickets.consume(JSON.parse(text(res)).data.ticket, '9', '42'), { ticket: 'cloud-ticket', identity })
  data = { ...data, connectionId: '' }
  assert.equal((await send()).status, 502)
})

test('collaborative workflow requests are pinned to the desktop actor and canvas', async () => {
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  for (const operation of ['invoke', 'getTask', 'external-task', 'external-task/result']) {
    for (const scenario of ['valid', 'before', 'token', 'after', 'environment', 'no-profile', 'missing-actor', 'invalid-canvas']) {
      let account = scenario === 'before' ? '43' : '42', calls = 0
      const profile = scenario === 'no-profile' ? undefined : async () => ({ userId: account, environment: scenario === 'environment' ? 'production' : 'test' })
      const handler = createHandler(async () => { if (scenario === 'token') account = '43'; return 'token' }, async () => {
        calls++
        if (scenario === 'after') account = '43'
        return Response.json({ code: 'OK', data: { status: 'ACCEPTED' } })
      }, profile)
      const res = response()
      const canvas = scenario === 'invalid-canvas' ? '9&canvasId=10' : '9'
      const headers = { 'content-type': 'application/json', ...(scenario === 'missing-actor' ? {} : { 'x-canvas-actor': '42' }) }
      const body = operation === 'invoke' ? '{"expectedCanvasVersion":"12"}' : '{"id":"9"}'
      await handler(request('POST', `${prefix}/game-ai-editor-center/api/v2/workflow/${operation}?canvasId=${canvas}`, body, headers), res, peer)
      if (operation === 'getTask' && scenario === 'missing-actor') {
        assert.equal(res.status, 200, `${operation} ${scenario}`)
        assert.equal(calls, 1)
        continue
      }
      const expected = scenario === 'valid' ? 200 : scenario === 'invalid-canvas' ? 400 : ['token', 'after'].includes(scenario) ? 502 : 403
      assert.equal(res.status, expected, `${operation} ${scenario}`)
      assert.equal(calls, ['valid', 'after'].includes(scenario) ? 1 : 0, `${operation} ${scenario}`)
    }
  }
})

test('personal external tasks may omit canvasId while remaining bound to the desktop actor', async () => {
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  for (const operation of ['external-task', 'external-task/result']) {
    for (const scenario of ['valid', 'stale', 'token', 'after', 'no-profile']) {
      let account = '42', calls = 0
      const profile = scenario === 'no-profile' ? undefined : async () => ({ userId: account, environment: 'test' })
      const handler = createHandler(async () => { if (scenario === 'token') account = '43'; return 'token' }, async () => {
        calls++
        if (scenario === 'after') account = '43'
        return Response.json({ code: 'OK', data: {} })
      }, profile)
      const res = response()
      const actor = scenario === 'stale' ? '43' : '42'
      await handler(request('POST', `${prefix}/game-ai-editor-center/api/v2/workflow/${operation}`, '{}', { 'content-type': 'application/json', 'x-canvas-actor': actor }), res, peer)
      const expected = scenario === 'valid' ? 200 : ['token', 'after'].includes(scenario) ? 502 : 403
      assert.equal(res.status, expected, `${operation} ${scenario}`)
      assert.equal(calls, ['valid', 'after'].includes(scenario) ? 1 : 0)
    }
  }
})

for (const action of ['partialUpdate', 'saveOrUpdate', 'share']) test(`actor-bound ${action} rejects account changes and leaves older callers supported`, async () => {
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const path = `${prefix}/game-ai-editor-center/api/canvas/${action}`
  for (const scenario of ['valid', 'legacy', 'stale', 'token', 'after', 'no-profile']) {
    let account = '42', calls = 0
    const profile = scenario === 'no-profile' ? undefined : async () => ({ userId: account, environment: 'test' })
    const handler = createHandler(async () => { if (scenario === 'token') account = '43'; return 'token' }, async () => {
      calls++
      if (scenario === 'after') account = '43'
      return Response.json({ code: 'OK', data: {} })
    }, profile)
    const res = response()
    const headers = { 'content-type': 'application/json', ...(scenario === 'legacy' ? {} : { 'x-canvas-actor': scenario === 'stale' ? '43' : '42' }) }
    await handler(request('POST', path, '{}', headers), res, peer)
    const expected = ['valid', 'legacy'].includes(scenario) ? 200 : ['token', 'after'].includes(scenario) ? 502 : 403
    assert.equal(res.status, expected, scenario)
    assert.equal(calls, ['valid', 'legacy', 'after'].includes(scenario) ? 1 : 0)
  }
})

test('account-bound requests preserve the original environment across a profile and process change', async () => {
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const original = process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT
  try {
    for (const path of [
      '/game-ai-editor-center/api/canvas/get', '/game-ai-editor-center/api/canvas/partialUpdate', '/game-ai-editor-center/api/v2/workflow/external-task',
      '/game-ai-editor-center/api/editor-project', '/order-server/api/cost/externalTask',
      '/game-ai-editor-center/api/v2/workflow/external-task/list?canvasId=9',
      '/material-server/asset/getByFileUrl', '/material-server/asset/addList',
    ]) {
      for (const scenario of ['valid', 'before', 'token', 'after']) {
        process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT = 'test'
        let environment = 'test', calls = 0
        const change = () => { environment = 'production'; process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT = 'production' }
        if (scenario === 'before') change()
        const handler = createHandler(async () => { if (scenario === 'token') change(); return 'token' }, async () => {
          calls++
          if (scenario === 'after') change()
          return Response.json({ code: 'OK', data: {} })
        }, async () => ({ userId: '42', environment }))
        const res = response()
        const method = path.endsWith('/editor-project') ? 'PUT' : 'POST'
        await handler(request(path.includes('/list?') ? 'GET' : method, prefix + path, '{}', {
          'content-type': 'application/json', 'x-canvas-actor': '42', 'x-canvas-environment': 'test',
        }), res, peer)
        assert.equal(res.status, scenario === 'valid' ? 200 : scenario === 'before' ? 403 : 502, `${path} ${scenario}`)
        assert.equal(calls, ['valid', 'after'].includes(scenario) ? 1 : 0)
      }
    }
  } finally {
    if (original === undefined) delete process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT
    else process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT = original
  }
})

test('editor project reads and saves reject missing, stale and changed desktop actors', async () => {
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  for (const method of ['GET', 'PUT']) {
    for (const scenario of ['valid', 'missing', 'changed', 'stale']) {
      let account = '42', calls = 0
      const handler = createHandler(async () => 'token', async () => {
        calls++
        if (scenario === 'changed') account = '43'
        return Response.json({ code: 'OK', data: null })
      }, async () => ({ userId: account, environment: 'test' }))
      const res = response()
      const path = prefix + '/game-ai-editor-center/api/editor-project' + (method === 'GET' ? '/get?canvasId=9&nodeId=edit' : '')
      const headers = scenario === 'missing' ? {} : { 'x-canvas-actor': scenario === 'stale' ? '43' : '42' }
      await handler(request(method, path, method === 'GET' ? '' : '{"canvasId":"9","nodeId":"edit"}', headers), res, peer)
      assert.equal(res.status, scenario === 'valid' ? 200 : scenario === 'changed' ? 502 : 403)
      assert.equal(calls, ['valid', 'changed'].includes(scenario) ? 1 : 0)
    }
  }
})

test('shared canvas upload forwards an exact Long ID under the verified desktop actor', async () => {
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const path = `${prefix}/game-ai-editor-center/upload/sts/token`
  const calls = []
  const actor = '9223372036854775807', canvasId = '9007199254740993'
  const handler = createHandler(async () => 'desktop-token', async (url, init) => {
    calls.push({ url, init })
    if (url.endsWith('/getUserDetail')) return new Response(`{"code":0,"data":{"id":${actor}}}`)
    return new Response(`{"code":"SUCCESS","data":{"userId":${actor},"dir":"123/canvas/${canvasId}/","securityToken":"secret"}}`)
  }, async () => ({ userId: actor, environment: 'test' }))
  const res = response()
  await handler(request('POST', path, JSON.stringify({ fileName: 'clip.mp4', libraryId: '1001', type: 1,
    canvasId, userId: '55', ownerId: '66' }), { 'content-type': 'application/json', 'x-canvas-actor': actor }), res, peer)
  assert.equal(res.status, 200)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.headers.token, 'desktop-token')
  assert.equal(calls[1].init.headers.token, 'desktop-token')
  assert.equal(calls[1].init.body, `{"fileName":"clip.mp4","libraryId":"1001","type":1,"canvasId":"${canvasId}","userId":${actor}}`)
  assert.equal(JSON.parse(text(res)).data.dir, `123/canvas/${canvasId}/`)
})

test('shared canvas STS rejects unbound actors, invalid IDs and credentials for another directory', async () => {
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const path = `${prefix}/game-ai-editor-center/upload/sts/token`
  const profile = async () => ({ userId: '42', environment: 'test' })
  for (const scenario of ['no-actor', 'wrong-actor', 'numeric', 'zero', 'leading-zero', 'overflow', 'wrong-dir', 'extra-dir', 'bad-owner', 'wrong-user']) {
    let calls = 0
    const handler = createHandler(async () => 'desktop-token', async url => {
      calls++
      if (url.endsWith('/getUserDetail')) return Response.json({ code: 0, data: { id: 42 } })
      const dir = ({ 'wrong-dir': '9/canvas/13/', 'extra-dir': '9/canvas/12/extra/', 'bad-owner': '0/canvas/12/' })[scenario] ?? '9/canvas/12/'
      return Response.json({ code: 'SUCCESS', data: { userId: scenario === 'wrong-user' ? 43 : 42, dir, securityToken: 'secret' } })
    }, profile)
    const canvasId = ({ numeric: 12, zero: '0', 'leading-zero': '012', overflow: '9223372036854775808' })[scenario] ?? '12'
    const headers = { 'content-type': 'application/json', ...(scenario !== 'no-actor' && { 'x-canvas-actor': scenario === 'wrong-actor' ? '43' : '42' }) }
    const res = response()
    await handler(request('POST', path, JSON.stringify({ fileName: 'frame.png', libraryId: '1001', type: 1, canvasId }), headers), res, peer)
    assert.equal(res.status, ['no-actor', 'wrong-actor'].includes(scenario) ? 403 : ['numeric', 'zero', 'leading-zero', 'overflow'].includes(scenario) ? 400 : 502, scenario)
    assert.equal(calls, ['wrong-dir', 'extra-dir', 'bad-owner', 'wrong-user'].includes(scenario) ? 2 : 0, scenario)
    assert.doesNotMatch(text(res), /secret/u)
  }
})

test('shared canvas STS denies an account change or upstream canvas permission refusal', async () => {
  const peer = { signal: new AbortController().signal, principal: { kind: 'owner' } }
  const path = `${prefix}/game-ai-editor-center/upload/sts/token`
  const payload = JSON.stringify({ fileName: 'frame.png', libraryId: '1001', type: 1, canvasId: '12' })
  const headers = { 'content-type': 'application/json', 'x-canvas-actor': '42' }
  for (const scenario of ['switched-after-identity', 'switched-after-sts', 'permission']) {
    let account = '42', calls = 0
    const handler = createHandler(async () => 'desktop-token', async url => {
      calls++
      if (url.endsWith('/getUserDetail')) {
        if (scenario === 'switched-after-identity') account = '43'
        return Response.json({ code: 0, data: { id: 42 } })
      }
      if (scenario === 'switched-after-sts') account = '43'
      if (scenario === 'permission') return Response.json({ code: 'FORBIDDEN', message: 'private upstream error' })
      return Response.json({ code: 'SUCCESS', data: { userId: 42, dir: '9/canvas/12/', securityToken: 'secret' } })
    }, async () => ({ userId: account, environment: 'test' }))
    const res = response()
    await handler(request('POST', path, payload, headers), res, peer)
    assert.equal(res.status, scenario === 'permission' ? 502 : 403, scenario)
    assert.equal(calls, scenario === 'switched-after-identity' ? 1 : 2, scenario)
    assert.doesNotMatch(text(res), /secret|private upstream error/u)
  }
})

test('invitation gateway binds the actor and environment, accepts only documented body and paths', async () => {
  const calls = []
  let profile = { userId: '7', environment: 'test' }
  const handler = gatewayHandler({ admit: admitBrowser(() => undefined) }, async () => 'current-token',
    async (url, init) => { calls.push({ url, init }); return new Response('{"code":"OK","data":{}}', { headers: { 'content-type': 'application/json' } }) },
    async () => profile)
  const base = `${prefix}/game-ai-editor-center/api/v2/canvas-invitations`
  const actor = { 'content-type': 'application/json', 'x-canvas-actor': '7', 'x-canvas-environment': 'test' }
  for (const action of ['preview', 'accept', 'decline']) {
    const res = response()
    await handler(request('POST', `${base}/${action}`, '{"token":"invite.123"}', actor), res)
    assert.equal(res.status, 200)
  }
  for (const [method, path, body, headers, status] of [
    ['GET', '/preview', '', actor, 405], ['POST', '/preview?x=1', '{"token":"x"}', actor, 405],
    ['POST', '/delete', '{"token":"x"}', actor, 404], ['POST', '/preview', '{"token":"x","other":1}', actor, 400],
    ['POST', '/preview', '{"token":"bad token"}', actor, 400], ['POST', '/preview', '{}', actor, 400],
    ['POST', '/preview', '{"token":"x"}', { 'x-canvas-actor': '7' }, 403],
    ['POST', '/preview', '{"token":"x"}', { 'x-canvas-environment': 'test' }, 403],
    ['POST', '/preview', '{"token":"x"}', { ...actor, 'x-canvas-actor': '8' }, 403],
    ['POST', '/preview', '{"token":"x"}', { ...actor, 'x-canvas-environment': 'production' }, 403],
  ]) {
    const res = response()
    await handler(request(method, base + path, body, headers), res)
    assert.equal(res.status, status, path)
  }
  assert.equal(calls.length, 3)
  assert.equal(calls[0].init.body.toString(), '{"token":"invite.123"}')
  profile = { userId: '8', environment: 'test' }
  const res = response()
  await handler(request('POST', `${base}/accept`, '{"token":"x"}', actor), res)
  assert.equal(res.status, 403)
  assert.equal(calls.length, 3)
})

test('invitation gateway discards a response when the account changes after dispatch', async () => {
  let actor = '7'
  const handler = gatewayHandler({ admit: admitBrowser(() => undefined) }, async () => 'current-token',
    async () => { actor = '8'; return new Response('{"code":"OK","data":{"canvasId":"7"}}', { headers: { 'content-type': 'application/json' } }) },
    async () => ({ userId: actor, environment: 'test' }))
  const res = response()
  await handler(request('POST', `${prefix}/game-ai-editor-center/api/v2/canvas-invitations/accept`, '{"token":"x"}',
    { 'x-canvas-actor': '7', 'x-canvas-environment': 'test' }), res)
  assert.equal(res.status, 502)
  assert.doesNotMatch(text(res), /canvasId/)
})
