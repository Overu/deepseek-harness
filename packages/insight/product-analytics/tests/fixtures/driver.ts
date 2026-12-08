/** A real Loader and RPC export one model switch with an HTTP retry. */
import { createServer } from 'node:http'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-api-gateway'
import type {} from '@insight-ai/product-analytics'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const overlay = process.argv[2]
if (overlay === undefined) throw new Error('Insight analytics fixture requires an overlay')
const captures: { authorization: string | undefined; contentType: string | undefined; body: object }[] = []
const server = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
  request.on('end', () => {
    captures.push({ authorization: request.headers.authorization, contentType: request.headers['content-type'],
      body: JSON.parse(Buffer.concat(chunks).toString()) as object })
    response.writeHead(captures.length === 1 ? 503 : 200, { 'content-type': 'application/json' }).end('{}')
  })
})
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Collector fixture has no port')
  process.env.DSH_INSIGHT_ANALYTICS_OTLP_URL = `http://127.0.0.1:${address.port}/v1/logs`
  process.env.DSH_INSIGHT_ANALYTICS_AUTHORIZATION = 'Basic dGVzdDpzZWNyZXQ='
  process.env.DSH_CLIENT_VERSION = 'synthetic-runtime'
  process.env.INSIGHT_DESKTOP_VERSION = 'synthetic-release'
  const bundle = fileURLToPath(new URL('../../cordis.patch.yml', import.meta.url))
  const ctx = await bootProductionProfile({ binName: 'insight-analytics-test', profile: 'headless', overlayPaths: [bundle, overlay] })
  try {
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const event = { eventName: 'model_switch', id: 'integration-event', timestamp: 1_800_000_000_000,
      attributes: { switch_from: 'test/first', switch_to: 'test/second', user_id: 'integration-user' } }
    await ctx.typertGateway.invoke({ namespace: 'insightAnalytics', method: 'report', args: { event }, peer })
  } finally { await ctx.fiber.dispose() }
  await writeFile('captures.json', JSON.stringify(captures))
} finally {
  const closed = once(server, 'close')
  server.close()
  server.closeAllConnections()
  await closed
}
