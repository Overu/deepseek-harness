/** A real Loader and RPC export a page display with an HTTP retry. */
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
const captures: { path: string | undefined; authorization: string | undefined; contentType: string | undefined; body: object }[] = []
const delivered = Promise.withResolvers<undefined>()
const server = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
  request.on('end', () => {
    captures.push({ path: request.url, authorization: request.headers.authorization, contentType: request.headers['content-type'],
      body: JSON.parse(Buffer.concat(chunks).toString()) as object })
    const logs = captures.filter(capture => capture.path === '/v1/logs')
    const status = request.url === '/v1/logs' && logs.length === 1 ? 503 : 200
    response.writeHead(status, { 'content-type': 'application/json' }).end('{}')
    if (logs.length >= 2 && captures.some(capture => capture.path === '/v1/metrics'
      && JSON.stringify(capture.body).includes('"name":"session_load_ms"'))) delivered.resolve(undefined)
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
  process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT = 'test'
  const bundle = fileURLToPath(new URL('../../cordis.patch.yml', import.meta.url))
  const ctx = await bootProductionProfile({ binName: 'insight-analytics-test', profile: 'headless', overlayPaths: [bundle, overlay],
    prepare: (scope) => {
      scope.provide('insightAccount', { getProfile: async () => ({ userId: 'integration-user',
        environment: 'test', productVersion: 'synthetic-release', platform: process.platform }) })
    },
  })
  try {
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const event = { eventName: 'page_view', id: 'integration-event', timestamp: 1_800_000_000_000,
      attributes: { page_name: 'skill_center', surface: 'main_panel', entry: 'unknown', user_id: 'untrusted-user' } }
    await ctx.typertGateway.invoke({ namespace: 'insightAnalytics', method: 'report', args: { event }, peer })
    const sample = { name: 'session_load_ms', value: 42, timestamp: 1_800_000_000_001,
      attributes: { user_id: 'forged-user', environment: 'forged-env', app_version: 'forged-version',
        platform: 'forged-platform', client_type: 'forged-client', mode: 'resume' } }
    await ctx.typertGateway.invoke({ namespace: 'insightAnalytics', method: 'reportMetric', args: { sample }, peer })
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([delivered.promise, new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => { reject(new Error(`Collector did not receive retry and metric: ${JSON.stringify(captures)}`)) }, 10_000)
      })])
    } finally { clearTimeout(timeout) }
  } finally { await ctx.fiber.dispose() }
  await writeFile('captures.json', JSON.stringify(captures))
} finally {
  const closed = once(server, 'close')
  server.close()
  server.closeAllConnections()
  await closed
}
