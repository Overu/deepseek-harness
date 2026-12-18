import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { pageHandler } from '../src/host/page-route.ts'

test('WebServer supplies the admitted owner to the Canvas page route', async t => {
  const dist = await mkdtemp(join(tmpdir(), 'canvas-admission-'))
  await writeFile(join(dist, 'index.html'), '<html><head></head><body>Canvas fixture</body></html>')
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose(); await rm(dist, { recursive: true, force: true }) })
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }).await()
  const authentication = new ConnectionAuthentication(ctx)
  const connection = new HostConnectionService(ctx, [])
  const peer = connection.createPeer({ principal: { kind: 'owner' } })
  await authentication.register({ authenticate: request => request.headers.authorization === 'canvas-fixture' ? peer : undefined })
  const route = ctx.plugin({
    name: 'canvas-admission-route-fixture',
    inject: ['webServer', 'connection'],
    apply(scope) { scope.effect(() => scope.webServer.register({ kind: 'prefix', path: '/desktop-canvas', handler: pageHandler(dist) })) },
  })
  await route.await()
  const url = `http://127.0.0.1:${ctx.webServer.port}/desktop-canvas/view?id=2873`
  assert.equal((await fetch(url)).status, 401)
  const response = await fetch(url, { headers: { authorization: 'canvas-fixture' } })
  assert.equal(response.status, 200)
  assert.match(await response.text(), /Canvas fixture/)
  await peer.dispose()
  assert.equal((await fetch(url, { headers: { authorization: 'canvas-fixture' } })).status, 401)
})
