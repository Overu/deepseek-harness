/** An owner can authorize only the account's checked release, never a renderer-provided install spec. */
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { centerHandler } from '../src/host/center-routes.ts'
import { CenterUpdate } from '../src/host/center-update.ts'
import { CenterStore } from '../src/host/center-state.ts'
import { centerUpdatePath } from '../src/shared/center-update.ts'

it('rejects non-owners, cross-site writes, extra body fields and unchecked releases', async () => {
  const unexpected = vi.fn(async (): Promise<never> => { throw new Error('Unexpected operation') })
  const update = new CenterUpdate({
    listBundles: unexpected, listPlugins: unexpected, removeBundle: unexpected,
    installBundle: unexpected, cancelInstall: unexpected,
  }, { recommended: unexpected, download: unexpected }, new CenterStore('.', 'test'), () => false)
  const handler = centerHandler(update)
  const peer = { principal: { kind: 'viewer' }, signal: new AbortController().signal }
  const server = createServer((req, res) => { void handler(req, res, peer) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected HTTP listener')
    const url = `http://127.0.0.1:${address.port}${centerUpdatePath}`
    const post = async (action: string, payload: object, site = 'same-origin', flag = '1') => {
      const response = await fetch(url + '/' + action, {
        method: 'POST', body: JSON.stringify(payload),
        headers: { 'sec-fetch-site': site, 'x-insight-center-update': flag, 'content-type': 'application/json' },
      })
      return response.status
    }
    expect((await fetch(url + '/status')).status).toBe(403)
    expect(await post('retry', {})).toBe(403)
    peer.principal.kind = 'owner'
    expect(await (await fetch(url + '/status')).json()).toEqual({ protocolVersion: 1, phase: 'idle' })
    expect(await post('retry', {}, 'cross-site')).toBe(403)
    expect(await post('retry', {}, 'same-origin', '0')).toBe(403)
    expect(await post('retry', { pluginId: 'another-plugin' })).toBe(400)
    expect(await post('apply', { candidateId: randomUUID(), url: 'untrusted' })).toBe(400)
    expect(await post('apply', { candidateId: randomUUID() })).toBe(409)
    expect(await post('check', { padding: 'a'.repeat(2050) })).toBe(400)
    expect(unexpected).not.toHaveBeenCalled()
  } finally {
    server.close()
    await update.dispose()
  }
})
