import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { WebRuntime } from '@deepseek-ai/dsh-web'
import { ShellEnvRegistry } from '@deepseek-ai/dsh-shell-env'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as plugin from '../../lib/index.js'
import { InsightAccount, InsightAccountAccessError } from '../../lib/host.js'

const previousSend = process.send
const previousConnected = process.connected
const previousHome = process.env.DSH_HOME
const previousNode = process.env.DSH_INSIGHT_SKILL_PROXY_NODE
const home = await mkdtemp(join(tmpdir(), 'insight-host-exports-'))
process.env.DSH_HOME = home
process.env.DSH_INSIGHT_SKILL_PROXY_NODE = process.execPath
process.send = (_message, callback) => {
  callback?.(null)
  return true
}
process.connected = true

const ctx = new Context()
try {
  await ctx.plugin(LlmRuntime).await()
  await ctx.plugin(WebRuntime).await()
  await ctx.plugin(ShellEnvRegistry, { dshHome: home }).await()
  const expectedRootExports = ['Config', 'apply', 'inject', 'name']
  if (JSON.stringify(Object.keys(plugin).sort()) !== JSON.stringify(expectedRootExports)) {
    throw new Error('Insight package root exposes Host service classes.')
  }
  await ctx.plugin(plugin, {
    requestTimeoutMs: 10_000, imageOffloadCountQuantum: 10, serviceEnvironment: 'test',
    skillProxyMaxActiveRequests: 8, skillProxyMaxBufferedRequestBytes: 16_777_216,
    skillProxyRequestTimeoutMs: 1_250_000,
  }).await()
  if (!(ctx.insightAccount instanceof InsightAccount)) {
    throw new Error('Insight root plugin and ./host do not share InsightAccount identity.')
  }
  if (!(new InsightAccountAccessError('failed') instanceof Error)) {
    throw new Error('InsightAccountAccessError is not an Error subclass.')
  }
  process.stdout.write('INSIGHT_HOST_EXPORTS_OK\n')
} finally {
  await ctx.fiber.dispose()
  if (previousSend === undefined) delete process.send
  else process.send = previousSend
  if (previousConnected === undefined) delete process.connected
  else process.connected = previousConnected
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  if (previousNode === undefined) delete process.env.DSH_INSIGHT_SKILL_PROXY_NODE
  else process.env.DSH_INSIGHT_SKILL_PROXY_NODE = previousNode
  await rm(home, { recursive: true, force: true })
}
