/** Fixed Insight Gateway model registration and Main-token request isolation. */
import { Context } from '@deepseek-ai/cordis'
import { installGatewayImage } from './fixtures/gateway-image.ts'
import LlmRuntime, { createAssistantMessage, createToolResultMessage, createUserMessage, expandAssistantStream, LlmError, ProviderRequestId, ReasoningEffortId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { ShellEnvRegistry } from '@deepseek-ai/dsh-shell-env'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { WebRuntime } from '@deepseek-ai/dsh-web'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InsightAccount, type InsightAccountTransport } from '../src/host.ts'
import * as Integration from '../src/host/index.ts'
import { createInsightModelGatewayAdapter, INSIGHT_MODEL_PROVIDER } from '../src/host/model-gateway.ts'
import type { InsightAccountHostMessage, InsightAccountRequestId } from '../src/shared/account-protocol.ts'

const INSIGHT_MODEL_ID = 'deepseek-flash'
const QWEN_MODEL_ID = 'qwen38-flash-next'
interface CatalogFixtureModel {
  id: string
  name: string
  aliases: string[]
  context_window: number
  max_output_tokens: number
  input_modalities: string[]
  output_modalities: string[]
  capabilities: { tools: boolean; streaming: boolean }
  reasoning_efforts: string[]
  default_reasoning_effort?: string
  api: string
  compat: Record<string, string | boolean>
  mock: boolean
  max_images?: number
}
const catalog = JSON.parse(readFileSync(new URL('./fixtures/model-catalog.json', import.meta.url), 'utf8')) as {
  object: string
  data: [CatalogFixtureModel, CatalogFixtureModel]
}
const catalogUrl = 'https://gapi-test.insight-aigc.com/insight-harness-llm-gateway/v1/models'
const contexts: Context[] = []
const homes: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

class AccountTransport implements InsightAccountTransport {
  readonly sent: InsightAccountHostMessage[] = []
  private listener: ((value: unknown) => void) | undefined

  send(message: InsightAccountHostMessage, _callback: (error: Error | null) => void): boolean {
    this.sent.push(message)
    return true
  }

  onMessage(listener: (value: unknown) => void): () => void {
    this.listener = listener
    return () => { this.listener = undefined }
  }

  onDisconnect(_listener: () => void): () => void { return () => {} }

  respond(requestId: InsightAccountRequestId, token: string): void {
    this.listener?.({ kind: 'insight-account-response', requestId, result: { ok: true, accessToken: token } })
  }

  fail(requestId: InsightAccountRequestId, reason: 'unavailable' | 'expired' | 'cancelled' | 'failed'): void {
    this.listener?.({ kind: 'insight-account-response', requestId, result: { ok: false, reason } })
  }
}

/** Bind the production Account transport seam to the test process for one test. */
function installProcessTransport(transport: AccountTransport): () => void {
  const connected = Object.getOwnPropertyDescriptor(process, 'connected')
  const send = Object.getOwnPropertyDescriptor(process, 'send')
  Object.defineProperty(process, 'connected', { configurable: true, value: true })
  Object.defineProperty(process, 'send', { configurable: true, value: transport.send.bind(transport) })
  return () => {
    if (connected === undefined) Reflect.deleteProperty(process, 'connected')
    else Object.defineProperty(process, 'connected', connected)
    if (send === undefined) delete process.send
    else Object.defineProperty(process, 'send', send)
  }
}

/** Force the production transport probe to take its unavailable branch without touching the Vitest IPC channel. */
function installUnavailableProcessTransport(): () => void {
  const connected = Object.getOwnPropertyDescriptor(process, 'connected')
  const send = Object.getOwnPropertyDescriptor(process, 'send')
  Object.defineProperty(process, 'connected', { configurable: true, value: false })
  Object.defineProperty(process, 'send', { configurable: true, value: undefined })
  return () => {
    if (connected === undefined) Reflect.deleteProperty(process, 'connected')
    else Object.defineProperty(process, 'connected', connected)
    if (send === undefined) delete process.send
    else Object.defineProperty(process, 'send', send)
  }
}

async function fixture(agentLoop = false, preload = true, models: readonly CatalogFixtureModel[] = catalog.data) {
  const context = new Context()
  contexts.push(context)
  if (agentLoop) await mountAgentLoopTestDependencies(context)
  else await context.plugin(LlmRuntime)
  const transport = new AccountTransport()
  let adapter!: ReturnType<typeof createInsightModelGatewayAdapter>
  let gatewayFiber!: ReturnType<Context['inject']>
  context.effect(function* () {
    const accountFiber = context.plugin((accountCtx) => {
      new InsightAccount(accountCtx, { requestTimeoutMs: 10_000, transport })
    })
    yield accountFiber.dispose
    gatewayFiber = context.inject(['insightAccount', 'llm'], (gatewayCtx) => {
      adapter = createInsightModelGatewayAdapter(gatewayCtx, 'test', 10)
      const unregister = gatewayCtx.llm.registerAdapter([INSIGHT_MODEL_PROVIDER], adapter)
      gatewayCtx.effect(() => async () => {
        unregister()
        await adapter.dispose()
      }, 'test: insight gateway registration')
    })
    yield gatewayFiber.dispose
  }, 'test: insight account and model gateway')
  await gatewayFiber
  if (preload) {
    const fetch = globalThis.fetch
    const token = vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('catalog-fixture-token')
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url === catalogUrl) return Response.json({ ...catalog, data: models })
      return fetch(input, init)
    }
    try {
      await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    } finally {
      globalThis.fetch = fetch
      token.mockRestore()
    }
  }
  return { adapter, context, transport }
}

/** Supply the real Host seams Integration now owns without creating an external business request. */
async function prepareIntegrationContext(context: Context): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-insight-integration-'))
  homes.push(home)
  vi.stubEnv('DSH_HOME', home)
  vi.stubEnv('DSH_AGENTS_HOME', join(home, 'agents'))
  vi.stubEnv('DSH_INSIGHT_SKILL_PROXY_NODE', process.execPath)
  await context.plugin(WebRuntime)
  await context.plugin(ShellEnvRegistry, { dshHome: home })
  await context.plugin(TypertRegistry)
  context.provide('agents', { get: () => undefined } as never)
  context.provide('sessionQuery', {} as never)
  context.provide('workingDirectory', { defaultDirectory: home } as never)
}

function accountRequests(transport: AccountTransport): Extract<InsightAccountHostMessage, { kind: 'insight-account-request' }>[] {
  return transport.sent.filter((message): message is Extract<InsightAccountHostMessage, { kind: 'insight-account-request' }> => message.kind === 'insight-account-request')
}

/** Consume one runtime stream and require an explicit terminal outcome. */
async function finishOf(chunks: AsyncIterable<StreamChunk>) {
  for await (const chunk of chunks) {
    if (chunk.type === 'finish') return chunk.reason
  }
  throw new Error('The model request ended without a finish chunk.')
}

/** Intercept the final SDK fetch so a wrong destination can never reach the network. */
function captureChatRequests() {
  interface ChatBody {
    model: string
    messages: { content?: string | { type: string; image_url?: { url: string } }[] }[]
  }
  const requests: { url: string; headers: Headers; body: ChatBody }[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    const body = await request.json() as ChatBody
    requests.push({ url: request.url, headers: request.headers, body })
    const chunk = {
      id: `reply-${requests.length}`, model: body.model,
      choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
    }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    })
  }))
  onTestFinished(() => { vi.unstubAllGlobals() })
  return requests
}

describe('Insight Gateway model adapter', () => {
  it('keeps Astra second only for the allowed account and isolates permission changes across Hosts', async () => {
    const alice = await fixture(false, false)
    const bob = await fixture(false, false)
    vi.spyOn(alice.context.insightAccount, 'getAccessToken').mockResolvedValue('alice')
    vi.spyOn(bob.context.insightAccount, 'getAccessToken').mockResolvedValue('bob')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    onTestFinished(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
    const astra = { ...catalog.data[1], id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', api: 'openai-responses', compat: {} }
    let allowed = 'alice'
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      const authorized = request.headers.get('authorization') === `Bearer ${allowed}`
      return Response.json({ ...catalog, data: authorized ? [catalog.data[0], astra, catalog.data[1]] : catalog.data })
    }))
    const ids = async (host: typeof alice) => (await host.adapter.listModels(INSIGHT_MODEL_PROVIDER)).map(m => m.id)
    const granted = [INSIGHT_MODEL_ID, astra.id, QWEN_MODEL_ID]
    const restricted = [INSIGHT_MODEL_ID, QWEN_MODEL_ID]
    expect(await Promise.all([ids(alice), ids(bob)])).toEqual([granted, restricted])
    for (const host of [alice, bob]) host.adapter.startCatalogRefresh(300_000)
    allowed = 'bob'
    await vi.advanceTimersByTimeAsync(300_000)
    expect(await Promise.all([ids(alice), ids(bob)])).toEqual([restricted, granted])
  })

  it.each([
    { config: {}, seconds: 300 },
    { config: { modelCatalogRefreshSeconds: 17 }, seconds: 17 },
  ])('polls the catalog after $seconds seconds through the Host plugin', async ({ config, seconds }) => {
    const context = new Context()
    contexts.push(context)
    await context.plugin(LlmRuntime)
    await prepareIntegrationContext(context)
    const restore = installProcessTransport(new AccountTransport())
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    onTestFinished(() => { vi.useRealTimers(); vi.unstubAllGlobals(); restore() })
    const requests = vi.fn<typeof fetch>(async () => Response.json(catalog))
    vi.stubGlobal('fetch', requests)
    const plugin = context.plugin(Integration, {
      ...config, serviceEnvironment: 'test', requestTimeoutMs: 10_000, imageOffloadCountQuantum: 10,
      skillProxyMaxActiveRequests: 8, skillProxyMaxBufferedRequestBytes: 16_777_216, skillProxyRequestTimeoutMs: 1_250_000,
    })
    await plugin
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('fixture-token')
    await context.llm.listModels(INSIGHT_MODEL_PROVIDER)
    await vi.advanceTimersByTimeAsync(seconds * 1_000 - 1)
    expect(requests).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(requests).toHaveBeenCalledTimes(2)
    expect(requests).toHaveBeenLastCalledWith(catalogUrl, expect.anything())
    await plugin.dispose()
  })

  it('shares one five-minute poll across picker reads and stops when the account closes', async () => {
    const { adapter, context } = await fixture()
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    onTestFinished(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
    const updated = vi.fn()
    context.on('llm/models-updated', updated)
    const period = 300_000
    const poll = Promise.withResolvers<Response>()
    const requests = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(catalog))
      .mockReturnValueOnce(poll.promise).mockResolvedValueOnce(Response.json(catalog))
    vi.stubGlobal('fetch', requests)
    adapter.startCatalogRefresh(period)
    adapter.startCatalogRefresh(period)
    const list = () => adapter.listModels(INSIGHT_MODEL_PROVIDER)
    await vi.advanceTimersByTimeAsync(period - 1)
    await Promise.all([list(), list()])
    expect(requests).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(requests).toHaveBeenCalledTimes(1)
    expect(updated).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(period * 2)
    expect(requests).toHaveBeenCalledTimes(2)
    expect(await list()).toHaveLength(2)
    poll.resolve(Response.json({ ...catalog, data: [catalog.data[0]] }))
    await vi.waitFor(() => { expect(updated).toHaveBeenCalledTimes(1) })
    expect(await list()).toMatchObject([{ id: INSIGHT_MODEL_ID }])
    expect(adapter.defaultModelId(QWEN_MODEL_ID)).toBe(INSIGHT_MODEL_ID)
    await vi.advanceTimersByTimeAsync(period)
    expect(await list()).toHaveLength(2)
    expect(adapter.defaultModelId(QWEN_MODEL_ID)).toBe(QWEN_MODEL_ID)
    expect(updated).toHaveBeenCalledTimes(2)
    await adapter.dispose()
    await vi.advanceTimersByTimeAsync(period * 2)
    expect(requests).toHaveBeenCalledTimes(3)
  })

  it.each([true, false])('keeps a denial hidden after a stale poll and failed refresh (listed: %s)', async (listed) => {
    const { adapter, context } = await fixture(false, true, listed ? catalog.data : [catalog.data[0]])
    const updated = vi.fn()
    context.on('llm/models-updated', updated)
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    onTestFinished(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
    const stale = Promise.withResolvers<Response>()
    const refresh = vi.fn<typeof fetch>().mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(Response.json(catalog))
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      if (request.url === catalogUrl) return refresh(input, init)
      return Response.json({}, { status: 403, headers: { 'X-Insight-Model-Access': 'denied' } })
    }))
    adapter.startCatalogRefresh(300_000)
    await vi.advanceTimersByTimeAsync(300_000)
    const attempt = { provider: INSIGHT_MODEL_PROVIDER, model: QWEN_MODEL_ID, messages: [] }
    const call = listed ? adapter : await adapter.prepareCall(attempt.provider, attempt.model)
    await expect(finishOf(call.stream(attempt))).resolves.toMatchObject({
      kind: 'error', failure: { code: 'MODEL_ACCESS_DENIED' },
    })
    expect(refresh).toHaveBeenCalledTimes(2)
    stale.resolve(Response.json(catalog))
    await vi.advanceTimersByTimeAsync(1)
    const signal = new AbortController().signal
    expect(await adapter.selectionAccess(QWEN_MODEL_ID, signal)).toBe('denied')
    expect(await adapter.listModels(INSIGHT_MODEL_PROVIDER)).toMatchObject([{ id: INSIGHT_MODEL_ID }])
    expect(updated).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(await adapter.selectionAccess(QWEN_MODEL_ID, signal)).toBe('allowed')
    expect(refresh).toHaveBeenCalledTimes(3)
    await adapter.dispose()
  })

  it('resolves known routes and hidden aliases without any extra account or permission request', async () => {
    const { adapter, context } = await fixture()
    const getToken = vi.spyOn(context.insightAccount, 'getAccessToken')
    const signal = new AbortController().signal
    expect(await adapter.selectionAccess('deepseek-v4-flash', signal)).toBe('allowed')
    expect(await adapter.selectionAccess(INSIGHT_MODEL_ID, signal)).toBe('allowed')
    await context.llm.prepareCall({ provider: INSIGHT_MODEL_PROVIDER, model: INSIGHT_MODEL_ID }, signal)
    expect(getToken).not.toHaveBeenCalled()
  })

  it.each([
    { status: 403, header: 'denied', hint: 'denied' },
    { status: 403, header: '', hint: 'unknown' },
    { status: 401, header: 'denied', hint: 'unknown' },
    { status: 503, header: 'denied', hint: 'unknown' },
    { status: 200, header: '', hint: 'unknown' },
  ])('checks a missing route and maps $status/$header to $hint without trusting provider text', async ({ status, header, hint }) => {
    const { adapter, context } = await fixture(false, true, [catalog.data[0]])
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account')
    const requests: Request[] = []
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      requests.push(request)
      if (request.url === catalogUrl) return Response.json({ ...catalog, data: [catalog.data[0]] })
      return Response.json({ detail: { code: 'MODEL_ACCESS_DENIED', message: 'private failure' } },
        { status, headers: { 'X-Insight-Model-Access': header } })
    }))
    onTestFinished(() => { vi.unstubAllGlobals() })
    const signal = new AbortController().signal
    expect(await adapter.selectionAccess(QWEN_MODEL_ID, signal)).toBe(hint)
    expect(requests[0]).toMatchObject({ method: 'POST', url: catalogUrl + '/check-access' })
    expect(requests[0]!.headers.get('authorization')).toBe('Bearer account')
    expect(await requests[0]!.json()).toEqual({ model: QWEN_MODEL_ID })
    expect(requests.filter(r => r.url === catalogUrl)).toHaveLength(hint === 'denied' ? 1 : 0)
  })

  it('rejects an explicit subagent selection before admission only on a confirmed denial', async () => {
    const { context } = await fixture(false, true, [catalog.data[0]])
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account')
    const requests = vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      if (request.url === catalogUrl) return Response.json({ ...catalog, data: [catalog.data[0]] })
      return new Response(null, { status: 403, headers: { 'X-Insight-Model-Access': 'denied' } })
    })
    vi.stubGlobal('fetch', requests)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const config = { provider: INSIGHT_MODEL_PROVIDER, model: QWEN_MODEL_ID }
    await expect(context.llm.resolveCallConfig(config)).rejects.toMatchObject({
      code: 'MODEL_ACCESS_DENIED', message: '当前模型已无使用权限，请重新选择模型',
    })
    await expect(context.llm.resolveCallConfig(config)).rejects.toMatchObject({ code: 'MODEL_ACCESS_DENIED' })
    expect(requests.mock.calls.map(([input, init]) => new Request(input, init).url)).toEqual([
      catalogUrl + '/check-access', catalogUrl,
    ])
  })

  it('reports revocation if a queued selection disappears before preparation and reloads it after reauthorization', async () => {
    const { adapter, context } = await fixture()
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account')
    let allowed = false
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      if (request.url === catalogUrl) return Response.json({ ...catalog, data: allowed ? catalog.data : [catalog.data[0]] })
      if (request.url !== catalogUrl + '/check-access') throw new Error('unexpected request')
      if (allowed) return Response.json({ allowed: true, model: QWEN_MODEL_ID })
      return Response.json({ detail: { code: 'MODEL_ACCESS_DENIED' } },
        { status: 403, headers: { 'x-insight-model-access': 'denied' } })
    }))
    onTestFinished(() => { vi.unstubAllGlobals() })
    await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    const config = { provider: INSIGHT_MODEL_PROVIDER, model: QWEN_MODEL_ID, reasoningEffort: ReasoningEffortId('high') }
    const prepared = await context.llm.prepareCall(config)
    await expect(finishOf(prepared.stream({ ...config, messages: [] }))).resolves.toMatchObject({
      kind: 'error', failure: { code: 'MODEL_ACCESS_DENIED', message: '当前模型已无使用权限，请重新选择模型' },
    })
    allowed = true
    await expect(adapter.prepareCall(INSIGHT_MODEL_PROVIDER, QWEN_MODEL_ID)).resolves.toMatchObject({ model: { id: QWEN_MODEL_ID } })
  })

  it.each(['openai-responses', 'openai-completions', 'anthropic-messages'])(
    'distinguishes a gateway access denial from a provider 403 on %s after admission', async (api) => {
      const model = { ...catalog.data[1], api, compat: {} }
      const { adapter, context } = await fixture(false, true, [catalog.data[0], model])
      vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account')
      const updates = vi.fn()
      context.on('llm/models-updated', updates)
      let marked = true
      const fetch = vi.fn(async () => Response.json(
        { detail: { code: 'MODEL_ACCESS_DENIED', message: 'private failure' } },
        { status: 403, headers: marked ? { 'X-Insight-Model-Access': 'denied' } : {} },
      ))
      const directory = vi.fn(async () => Response.json({ ...catalog, data: [catalog.data[0]] }))
      vi.stubGlobal('fetch', (input: RequestInfo | URL) =>
        (input instanceof Request ? input.url : String(input)) === catalogUrl ? directory() : fetch())
      onTestFinished(() => { vi.unstubAllGlobals() })
      const original = await adapter.prepareCall(INSIGHT_MODEL_PROVIDER, model.id)
      const send = () => finishOf(original.stream({ provider: INSIGHT_MODEL_PROVIDER, model: model.id, messages: [] }))
      await expect(send()).resolves.toMatchObject({
        kind: 'error', failure: { code: 'MODEL_ACCESS_DENIED', status: 403, message: '当前模型已无使用权限，请重新选择模型' },
      })
      marked = false
      await expect(send()).resolves.toMatchObject({ kind: 'error', failure: { code: 'AUTH', status: 403 } })
      expect(updates).toHaveBeenCalledExactlyOnceWith(INSIGHT_MODEL_PROVIDER)
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(directory).toHaveBeenCalledTimes(1)
    },
  )

  it.each(['canvas', 'other', 'none'] as const)('adds only the Canvas strict flag to the %s request', async (kind) => {
    const tools = [{
      name: 'canvas_node_edit', description: 'Edit Canvas nodes.',
      parameters: { type: 'object', properties: { ops: { type: 'array', items: {
        oneOf: [{ type: 'object', additionalProperties: true }, { type: 'string' }],
      } } } },
    }, { name: 'canvas_get', description: 'Read Canvas.', parameters: { type: 'object' } }]
    const selected = kind === 'canvas' ? tools : kind === 'other' ? tools.slice(1) : undefined
    const requests: unknown[] = []
    const originalFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url !== 'https://gapi-test.insight-aigc.com/insight-harness-llm-gateway/v1/chat/completions') return originalFetch(input, init)
      if (typeof init?.body !== 'string') throw new Error('Gateway request must carry a JSON string body.')
      requests.push(JSON.parse(init.body))
      return new Response('data: {"id":"strict-probe","choices":[{"index":0,"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    }))
    try {
      const { adapter, transport } = await fixture()
      const result = (async () => {
        const chunks: StreamChunk[] = []
        for await (const chunk of adapter.stream({
          provider: INSIGHT_MODEL_PROVIDER, model: INSIGHT_MODEL_ID, messages: [],
          ...selected === undefined ? {} : { tools: selected },
        })) chunks.push(chunk)
        return chunks
      })()
      await vi.waitFor(() => { expect(accountRequests(transport)).toHaveLength(1) })
      transport.respond(accountRequests(transport)[0]!.requestId, 'fixture-token')
      expect(await result).toContainEqual(expect.objectContaining({ type: 'finish', reason: { kind: 'stop' } }))
      expect(requests).toHaveLength(1)
      expect(requests[0]).toEqual(expect.objectContaining({
        ...selected === undefined ? {} : { tools: selected.map(tool => ({
          type: 'function', function: { ...tool, ...tool.name === 'canvas_node_edit' ? { strict: true } : {} },
        })) },
      }))
      if (selected === undefined) expect(requests[0]).not.toHaveProperty('tools')
      expect(tools[0]).not.toHaveProperty('strict')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(['transport', 'sdk', 'finish'] as const)('persists %s diagnostics through the real Agent request', async (mode) => {
    const privateCause = Object.assign(new Error('https://private.example/?token=secret-token cookie=private-cookie'), {
      code: 'ECONNRESET', errno: 'ECONNRESET', syscall: 'connect',
    })
    const failure = new LlmError('provider transport failure', 'TRANSPORT', {
      cause: privateCause, status: 503, providerRetryAfterMs: 125, requestId: ProviderRequestId('provider-request'),
    })
    const stream = vi.spyOn(PiAiAdapter.prototype, 'stream').mockImplementation(() => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<StreamChunk> {
        if (mode === 'transport') throw failure
        if (mode === 'sdk') throw new Error('provider transport failure', { cause: privateCause })
        yield { type: 'finish', reason: { kind: 'error', failure: failure.failure } }
      },
    }))
    try {
      const { context } = await fixture(true)
      const harness = await mountAgentLoopTestHarness(context)
      const agent = await harness.create(SessionId(`gateway-diagnostic-${mode}`), {
        provider: INSIGHT_MODEL_PROVIDER, model: INSIGHT_MODEL_ID,
      })
      const routed: unknown[] = []
      context.on('agent/request-error', ({ failure: routedFailure }, next) => {
        routed.push(routedFailure)
        return next()
      }, { global: true })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'test request' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      const attempt = agent.session.snapshotEvents().find(event => event.type === 'assistant/attempt')
      expect(attempt).toBeDefined()
      if (attempt?.type !== 'assistant/attempt') throw new Error('failed request did not persist its stream')
      const finish = expandAssistantStream(attempt.data.stream).map(member => member.chunk)
        .find(chunk => chunk.type === 'finish')
      if (finish?.type !== 'finish' || finish.reason.kind !== 'error') throw new Error('failed request did not persist its failure')
      const prefix = mode === 'finish' ? '模型网络请求失败，请检查网络后重试' : 'provider transport failure'
      const message = `${prefix} [Insight Gateway source=model-stream`
        + (mode === 'finish' ? ']' : ' causeCode=ECONNRESET errno=ECONNRESET syscall=connect]')
      expect(finish.reason.failure.message).toMatch(/traceId=[0-9a-f-]{36}/)
      const diagnostic = { ...finish.reason.failure, message: finish.reason.failure.message.replace(/ traceId=[0-9a-f-]{36}/, '') }
      expect(diagnostic).toEqual(mode === 'sdk'
        ? { code: 'UNKNOWN', message }
        : { ...failure.failure, message })
      expect(routed).toEqual([finish.reason.failure])
      const exported = JSON.stringify(attempt)
      for (const secret of ['private.example', 'secret-token', 'private-cookie']) expect(exported).not.toContain(secret)
    } finally {
      stream.mockRestore()
    }
  })

  it('correlates concurrent failures and a successful retry with distinct request trace IDs', async () => {
    const requests: { traceId: string; result: ReturnType<typeof Promise.withResolvers<Response>> }[] = []
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_input, init) => {
      const traceId = new Headers(init?.headers).get('traceid')
      if (traceId === null) throw new Error('Gateway request must carry a trace ID.')
      const result = Promise.withResolvers<Response>()
      requests.push({ traceId, result })
      const signal = init?.signal
      const abort = () => { result.reject(new DOMException('Request cancelled', 'AbortError')) }
      signal?.addEventListener('abort', abort, { once: true })
      return result.promise.finally(() => { signal?.removeEventListener('abort', abort) })
    }))
    try {
      const { adapter, transport } = await fixture()
      const run = async () => {
        const chunks: StreamChunk[] = []
        for await (const chunk of adapter.stream({
          provider: INSIGHT_MODEL_PROVIDER, model: INSIGHT_MODEL_ID, messages: [],
        })) chunks.push(chunk)
        return chunks.find(chunk => chunk.type === 'finish')
      }
      const first = run()
      const second = run()
      await vi.waitFor(() => { expect(accountRequests(transport)).toHaveLength(2) })
      for (const request of accountRequests(transport)) transport.respond(request.requestId, 'private-token')
      await vi.waitFor(() => { expect(requests).toHaveLength(2) })
      const cause = Object.assign(new Error('Connect Timeout Error: private-address'), { code: 'UND_ERR_CONNECT_TIMEOUT' })
      for (const request of requests) request.result.reject(new TypeError('fetch failed', { cause }))
      const finishes = await Promise.all([first, second])
      for (const [index, finish] of finishes.entries()) {
        expect(finish).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'TIMEOUT' } } })
        if (finish?.type !== 'finish' || finish.reason.kind !== 'error') throw new Error('Timeout did not produce an error finish.')
        expect(finish.reason.failure.message).toContain(`traceId=${requests[index]!.traceId}`)
        expect(finish.reason.failure.message).not.toContain('private-address')
        expect(finish.reason.failure.message).not.toContain('private-token')
      }
      const retry = run()
      await vi.waitFor(() => { expect(accountRequests(transport)).toHaveLength(3) })
      transport.respond(accountRequests(transport)[2]!.requestId, 'private-token')
      await vi.waitFor(() => { expect(requests).toHaveLength(3) })
      requests[2]!.result.resolve(new Response('data: {"id":"successful-retry","choices":[{"index":0,"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      }))
      await expect(retry).resolves.toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(new Set(requests.map(request => request.traceId)).size).toBe(3)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('advertises the two managed models and resolves historical DeepSeek IDs without listing them', async () => {
    const { adapter, transport } = await fixture(false, false)
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      expect(request.url).toBe(catalogUrl)
      expect(request.headers.has('X-insight-Biz-Line')).toBe(false)
      expect(request.headers.has('token')).toBe(false)
      expect(request.headers.has('x-api-key')).toBe(false)
      expect(request.headers.get('authorization')).toBe('Bearer account-token')
      return Response.json(catalog)
    }))
    onTestFinished(() => { vi.unstubAllGlobals() })
    const listed = adapter.listModels(INSIGHT_MODEL_PROVIDER)
    await vi.waitFor(() => { expect(accountRequests(transport)).toHaveLength(1) })
    transport.respond(accountRequests(transport)[0]!.requestId, 'account-token')
    const models = await listed
    expect(models.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' },
      { id: 'qwen38-flash-next', name: 'Qwen3.8-Flash-Next' },
    ])
    const deepseek = await adapter.resolveModel(INSIGHT_MODEL_PROVIDER, INSIGHT_MODEL_ID)
    expect(deepseek).toMatchObject({ context: { contextWindow: 1_048_576 }, defaultMaxTokens: 256_000, inputModalities: ['text', 'image'] })
    expect(deepseek.reasoning?.efforts.map(level => level.id)).toEqual(['off', 'low', 'high', 'max'])
    for (const id of ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']) {
      await expect(adapter.resolveModel(INSIGHT_MODEL_PROVIDER, id)).resolves.toEqual({ ...deepseek, id })
    }
    const qwen = await adapter.resolveModel(INSIGHT_MODEL_PROVIDER, QWEN_MODEL_ID)
    expect(qwen).toMatchObject({ context: { contextWindow: 262_144 }, defaultMaxTokens: 32_768, inputModalities: ['text', 'image'] })
    expect(qwen.reasoning?.efforts.map(level => level.id)).toEqual(['low', 'high', 'max'])
    expect(qwen.reasoning).not.toHaveProperty('defaultEffort')
  })

  it('advertises per-model reasoning defaults and applies them to requests without overriding explicit effort', async () => {
    const { adapter, context } = await fixture(false, false)
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account-token')
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      ...catalog,
      data: [
        { ...catalog.data[0], default_reasoning_effort: 'max' },
        { ...catalog.data[1], default_reasoning_effort: 'high' },
      ],
    })))
    onTestFinished(() => { vi.unstubAllGlobals() })
    await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    for (const model of [INSIGHT_MODEL_ID, 'deepseek-v4-flash']) {
      await expect(adapter.resolveModel(INSIGHT_MODEL_PROVIDER, model)).resolves.toMatchObject({
        reasoning: { defaultEffort: 'max' },
      })
    }
    await expect(adapter.resolveModel(INSIGHT_MODEL_PROVIDER, QWEN_MODEL_ID)).resolves.toMatchObject({
      reasoning: { defaultEffort: 'high' },
    })
    const prepared = await adapter.prepareCall(INSIGHT_MODEL_PROVIDER, QWEN_MODEL_ID)
    expect(prepared.model.reasoning?.defaultEffort).toBe('high')
    const requests = captureChatRequests()
    const options = { provider: INSIGHT_MODEL_PROVIDER, model: QWEN_MODEL_ID, messages: [] }
    await expect(finishOf(context.llm.stream(options))).resolves.toEqual({ kind: 'stop' })
    await expect(finishOf(prepared.stream(options))).resolves.toEqual({ kind: 'stop' })
    await expect(finishOf(adapter.stream({ ...options, reasoningEffort: ReasoningEffortId('low') }))).resolves.toEqual({ kind: 'stop' })
    expect(requests.map(request => request.body)).toMatchObject([
      { reasoning_effort: 'high' }, { reasoning_effort: 'high' }, { reasoning_effort: 'low' },
    ])
  })

  it.each([
    { default_reasoning_effort: 'medium' },
    { default_reasoning_effort: 'ultra' },
    { default_reasoning_effort: null },
    { default_reasoning_effort: 'high', reasoning_efforts: [] },
  ])('rejects a malformed reasoning default $default_reasoning_effort without replacing the catalog', async (fields) => {
    const { adapter, context } = await fixture()
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account-token')
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      ...catalog, data: [{ ...catalog.data[1], ...fields }],
    })))
    onTestFinished(() => { vi.unstubAllGlobals() })
    await expect(adapter.listModels(INSIGHT_MODEL_PROVIDER)).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' })
    await expect(adapter.resolveModel(INSIGHT_MODEL_PROVIDER, INSIGHT_MODEL_ID)).resolves.toMatchObject({ id: INSIGHT_MODEL_ID })
  })

  it.each([
    { api: 'unsupported-protocol' },
    { compat: { unsupportedSwitch: true } },
    { compat: { maxTokensField: 'unsupported' } },
    { api: 'openai-responses', compat: { supportsStore: true } },
    { api: 'anthropic-messages', compat: { maxTokensField: 'max_tokens' } },
    { reasoning_efforts: ['off'] },
  ])('rejects unsupported Gateway model settings without replacing the catalog', async (fields) => {
    const { adapter, context } = await fixture()
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account-token')
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      ...catalog, data: [{ ...catalog.data[1], ...fields }],
    })))
    await expect(adapter.listModels(INSIGHT_MODEL_PROVIDER)).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' })
    await expect(adapter.resolveModel(INSIGHT_MODEL_PROVIDER, INSIGHT_MODEL_ID)).resolves.toMatchObject({ id: INSIGHT_MODEL_ID })
  })

  it.each(['openai-responses', 'anthropic-messages'] as const)(
    'sends %s requests with the current account token', async (api) => {
      const model = { ...catalog.data[0], api, compat: {}, reasoning_efforts: [] }
      const { adapter, context } = await fixture(false, true, [model])
      const token = vi.spyOn(context.insightAccount, 'getAccessToken')
        .mockResolvedValueOnce('first-token').mockResolvedValueOnce('second-token')
      const observed: Headers[] = []
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
        const request = new Request(input, init)
        observed.push(request.headers)
        const frames = api === 'openai-responses'
          ? [
            { type: 'response.created', response: { id: 'response-id' } },
            { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'm', role: 'assistant', content: [] } },
            { type: 'response.output_text.delta', item_id: 'm', output_index: 0, content_index: 0, delta: 'done' },
            { type: 'response.output_item.done', output_index: 0, item: { type: 'message', id: 'm', role: 'assistant',
              content: [{ type: 'output_text', text: 'done', annotations: [] }] } },
            { type: 'response.completed', response: { id: 'response-id', status: 'completed', output: [],
              usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
          ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')
          : [
            { type: 'message_start', message: { id: 'message-id', type: 'message', role: 'assistant',
              model: model.id, content: [], stop_reason: null, stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 } } },
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } },
            { type: 'content_block_stop', index: 0 },
            { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
            { type: 'message_stop' },
          ].map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join('')
        return new Response(frames, { headers: { 'content-type': 'text/event-stream' } })
      }))
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await expect(finishOf(adapter.stream({ provider: INSIGHT_MODEL_PROVIDER, model: model.id, messages: [] })))
          .resolves.toEqual({ kind: 'stop' })
      }
      expect(token).toHaveBeenCalledTimes(2)
      expect(observed.map(headers => headers.has('X-insight-Biz-Line'))).toEqual([false, false])
      const authHeader = api === 'anthropic-messages' ? 'x-api-key' : 'authorization'
      expect(observed.every(headers => !headers.has('token'))).toBe(true)
      const credentials = observed.map(headers => headers.get(authHeader))
      expect(credentials).toEqual(api === 'anthropic-messages' ? ['first-token', 'second-token'] : ['Bearer first-token', 'Bearer second-token'])
    },
  )

  it('uses the published catalog for default and saved reasoning preferences', async () => {
    const { adapter, context } = await fixture(false, false)
    expect(() => adapter.defaultModelId()).toThrow('请先加载模型列表')
    expect(adapter.supportsReasoningEffort('unknown', ReasoningEffortId('high'))).toBe(false)
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account-token')
    let models: CatalogFixtureModel[] = []
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ object: 'list', data: models })))
    onTestFinished(() => { vi.unstubAllGlobals() })
    await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    expect(() => adapter.defaultModelId()).toThrow('没有支持工具和流式响应的模型')
    models = [catalog.data[0], catalog.data[1]]
    await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    expect(adapter.defaultModelId()).toBe(INSIGHT_MODEL_ID)
    expect(adapter.defaultModelId('deepseek-v4-flash')).toBe('deepseek-v4-flash')
    expect(adapter.defaultModelId('removed')).toBe(INSIGHT_MODEL_ID)
    expect(adapter.supportsReasoningEffort('deepseek-v4-flash', ReasoningEffortId('high'))).toBe(true)
    models = [{ ...catalog.data[0], reasoning_efforts: ['low'] }]
    await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    expect(adapter.supportsReasoningEffort('deepseek-v4-flash', ReasoningEffortId('high'))).toBe(false)
    expect(adapter.supportsReasoningEffort('deepseek-v4-flash', ReasoningEffortId('low'))).toBe(true)
  })

  it('chooses a model that supports tools and streaming when the preferred model cannot', async () => {
    const { adapter, context } = await fixture(false, false)
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account-token')
    let models: CatalogFixtureModel[] = [
      { ...catalog.data[0], mock: true, capabilities: { tools: false, streaming: true } }, catalog.data[1],
    ]
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ object: 'list', data: models })))
    onTestFinished(() => { vi.unstubAllGlobals() })
    await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    expect(adapter.defaultModelId()).toBe(QWEN_MODEL_ID)
    expect(adapter.defaultModelId('deepseek-v4-flash')).toBe(QWEN_MODEL_ID)
    expect(adapter.defaultModelId(QWEN_MODEL_ID)).toBe(QWEN_MODEL_ID)
    models = [catalog.data[0], { ...catalog.data[1], capabilities: { tools: true, streaming: false } }]
    await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    expect(adapter.defaultModelId(QWEN_MODEL_ID)).toBe(INSIGHT_MODEL_ID)
    models = [{ ...catalog.data[0], capabilities: { tools: false, streaming: true } }]
    await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    expect(() => adapter.defaultModelId()).toThrow('没有支持工具和流式响应的模型')
  })

  it('refreshes the authenticated directory and resolves a new model and its hidden alias', async () => {
    const { adapter, context } = await fixture(false, false)
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account-token')
    const newModel = {
      ...catalog.data[1], id: 'server-added-model', name: 'Server model', aliases: ['old-server-model'],
      context_window: 9000, max_output_tokens: 1234, reasoning_efforts: ['low'], mock: true,
    }
    let response = { object: 'list', data: [newModel] }
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init)
      if (request.url === catalogUrl + '/check-access') return new Response(null, { status: 400 })
      expect(request.url).toBe(catalogUrl)
      expect(request.headers.get('authorization')).toBe('Bearer account-token')
      return Response.json(response)
    })
    vi.stubGlobal('fetch', fetch)
    onTestFinished(() => { vi.unstubAllGlobals() })
    expect(await adapter.listModels(INSIGHT_MODEL_PROVIDER)).toMatchObject([{ id: 'server-added-model', name: 'Server model [Mock]' }])
    const model = await adapter.resolveModel(INSIGHT_MODEL_PROVIDER, 'server-added-model')
    expect(model).toMatchObject({ context: { contextWindow: 9000 }, defaultMaxTokens: 1234, inputModalities: ['text', 'image'] })
    expect(model.reasoning?.efforts.map(effort => effort.id)).toEqual(['low'])
    await expect(adapter.resolveModel(INSIGHT_MODEL_PROVIDER, 'old-server-model')).resolves.toMatchObject({ id: 'old-server-model' })
    expect(fetch).toHaveBeenCalledTimes(1)
    response = { object: 'list', data: [{ ...newModel, id: 'replacement-model', aliases: [] }] }
    expect(await adapter.listModels(INSIGHT_MODEL_PROVIDER)).toMatchObject([{ id: 'replacement-model' }])
    await expect(adapter.resolveModel(INSIGHT_MODEL_PROVIDER, 'server-added-model')).rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
  })

  it('does not let a slower refresh overwrite a newer catalog', async () => {
    const { adapter, context } = await fixture(false, false)
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account-token')
    const firstResponse = Promise.withResolvers<Response>()
    const firstStarted = Promise.withResolvers<undefined>()
    let calls = 0
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      if (new Request(input, init).url === catalogUrl + '/check-access') return new Response(null, { status: 400 })
      calls += 1
      if (calls === 1) {
        firstStarted.resolve(undefined)
        return firstResponse.promise
      }
      return Response.json({ object: 'list', data: [{ ...catalog.data[1], id: 'newer', aliases: [] }] })
    }))
    onTestFinished(() => { vi.unstubAllGlobals() })
    const first = adapter.listModels(INSIGHT_MODEL_PROVIDER)
    await firstStarted.promise
    expect(await adapter.listModels(INSIGHT_MODEL_PROVIDER)).toMatchObject([{ id: 'newer' }])
    firstResponse.resolve(Response.json({ object: 'list', data: [{ ...catalog.data[1], id: 'older', aliases: [] }] }))
    expect(await first).toMatchObject([{ id: 'newer' }])
    await expect(adapter.resolveModel(INSIGHT_MODEL_PROVIDER, 'newer')).resolves.toMatchObject({ id: 'newer' })
    await expect(adapter.resolveModel(INSIGHT_MODEL_PROVIDER, 'older')).rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
  })

  it('rejects failed and malformed catalog responses instead of using a static model', async () => {
    const { adapter, context } = await fixture(false, false)
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account-token')
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('not available', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ object: 'list', data: [{ id: 'broken' }] }))
    vi.stubGlobal('fetch', fetch)
    onTestFinished(() => { vi.unstubAllGlobals() })
    await expect(adapter.listModels(INSIGHT_MODEL_PROVIDER)).rejects.toBeDefined()
    await expect(adapter.resolveModel(INSIGHT_MODEL_PROVIDER, INSIGHT_MODEL_ID)).rejects.toBeDefined()
  })

  it('keeps a prepared catalog generation and dispatches a historical alias to its canonical ID', async () => {
    const { adapter, context } = await fixture(false, false)
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account-token')
    let model = { ...catalog.data[1], id: 'canonical', aliases: ['historical'], max_output_tokens: 1234 }
    const bodies: { model: string; max_tokens: number }[] = []
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      if (request.url === catalogUrl) return Response.json({ object: 'list', data: [model] })
      bodies.push(await request.json() as { model: string; max_tokens: number })
      return new Response('data: {"id":"reply","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    }))
    onTestFinished(() => { vi.unstubAllGlobals() })
    await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    const prepared = await adapter.prepareCall(INSIGHT_MODEL_PROVIDER, 'historical')
    model = { ...model, max_output_tokens: 100 }
    await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    await finishOf(prepared.stream({ provider: INSIGHT_MODEL_PROVIDER, model: 'historical', messages: [], maxTokens: 2000 }))
    await finishOf(adapter.stream({ provider: INSIGHT_MODEL_PROVIDER, model: 'historical', messages: [], maxTokens: 2000 }))
    expect(bodies.map(({ model, max_tokens }) => ({ model, max_tokens }))).toEqual([
      { model: 'canonical', max_tokens: 1234 }, { model: 'canonical', max_tokens: 100 },
    ])
  })

  it.each(['tools', 'streaming'] as const)('rejects requests when the catalog disables %s', async (capability) => {
    const { adapter, context } = await fixture(false, false)
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account-token')
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({
      object: 'list', data: [{ ...catalog.data[1], capabilities: { tools: capability !== 'tools', streaming: capability !== 'streaming' } }],
    }))
    vi.stubGlobal('fetch', fetch)
    onTestFinished(() => { vi.unstubAllGlobals() })
    await adapter.listModels(INSIGHT_MODEL_PROVIDER)
    const tools = [{ name: 'test', description: 'test', parameters: { type: 'object' } }]
    const pending = adapter.stream({ provider: INSIGHT_MODEL_PROVIDER, model: QWEN_MODEL_ID, messages: [], tools })
      [Symbol.asyncIterator]().next()
    await expect(pending).rejects.toMatchObject({ code: 'UNSUPPORTED_OPTION' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('cancels an in-flight catalog request when disposed', async () => {
    const { adapter, context } = await fixture(false, false)
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('account-token')
    const started = Promise.withResolvers<undefined>()
    const cancelled = Promise.withResolvers<undefined>()
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_input, init) => {
      started.resolve(undefined)
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          cancelled.resolve(undefined)
          reject(new DOMException('aborted', 'AbortError'))
        }, { once: true })
      })
    }))
    onTestFinished(() => { vi.unstubAllGlobals() })
    const pending = adapter.listModels(INSIGHT_MODEL_PROVIDER)
    await started.promise
    const disposing = adapter.dispose()
    await cancelled.promise
    await expect(pending).rejects.toBeDefined()
    await disposing
  })

  it.each([
    { effort: undefined, maxTokens: undefined, expectedTokens: 32_768 },
    { effort: 'low', maxTokens: 512, expectedTokens: 512 },
    { effort: 'high', maxTokens: 65_536, expectedTokens: 32_768 },
    { effort: 'max', maxTokens: undefined, expectedTokens: 32_768 },
  ])('sends Qwen effort $effort and output cap $expectedTokens via the authenticated route', async ({ effort, maxTokens, expectedTokens }) => {
    const requests = captureChatRequests()
    const { context } = await fixture()
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('fixture-token')
    const finish = await finishOf(context.llm.stream({
      provider: INSIGHT_MODEL_PROVIDER, model: QWEN_MODEL_ID, messages: [],
      ...effort === undefined ? {} : { reasoningEffort: ReasoningEffortId(effort) },
      ...maxTokens === undefined ? {} : { maxTokens },
    }))
    expect(finish).toEqual({ kind: 'stop' })
    expect(requests).toHaveLength(1)
    const request = requests[0]!
    expect(request.url).toBe('https://gapi-test.insight-aigc.com/insight-harness-llm-gateway/v1/chat/completions')
    expect(request.headers.get('authorization')).toBe('Bearer fixture-token')
    expect(request.headers.has('X-insight-Biz-Line')).toBe(false)
    expect(request.headers.has('token')).toBe(false)
    expect(request.headers.get('traceid')).toMatch(/^[0-9a-f-]{36}$/i)
    expect(request.body).toMatchObject({ model: 'qwen38-flash-next', max_tokens: expectedTokens, stream: true })
    expect(request.body).not.toHaveProperty('thinking')
    if (effort === undefined) expect(request.body).not.toHaveProperty('reasoning_effort')
    else expect(request.body).toHaveProperty('reasoning_effort', effort)
  })

  it('switches an existing DeepSeek Off conversation to Qwen Default without sending Off', async () => {
    const requests = captureChatRequests()
    const { context } = await fixture(true)
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('fixture-token')
    const harness = await mountAgentLoopTestHarness(context)
    const provider = INSIGHT_MODEL_PROVIDER
    const agent = await harness.create(SessionId('switch-to-qwen'), { provider, model: INSIGHT_MODEL_ID, reasoningEffort: ReasoningEffortId('off') })
    const message = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    agent.followup(message('First turn'))
    await agent.whenIdle()
    agent.model.select({ provider, model: QWEN_MODEL_ID })
    agent.followup(message('Second turn'))
    await agent.whenIdle()
    expect(requests.map(request => request.body.model)).toEqual([INSIGHT_MODEL_ID, QWEN_MODEL_ID])
    expect(requests[0]!.body).toHaveProperty('thinking.type', 'disabled')
    expect(requests[1]!.body).not.toHaveProperty('thinking')
    expect(requests[1]!.body).not.toHaveProperty('reasoning_effort')
  })

  it.each([
    { model: QWEN_MODEL_ID, count: 1, offloaded: 0 },
    { model: QWEN_MODEL_ID, count: 20, offloaded: 0 },
    { model: QWEN_MODEL_ID, count: 21, offloaded: 0 },
    { model: QWEN_MODEL_ID, count: 21, offloaded: 1 },
    { model: INSIGHT_MODEL_ID, count: 21, offloaded: 0 },
    { model: 'other-limited-model', count: 21, offloaded: 0 },
  ])('forwards $model user and tool images ($count occurrences, $offloaded offloaded)', async ({ model, count, offloaded }) => {
    const requests = captureChatRequests()
    const { context } = await fixture(false, true, [...catalog.data, { ...catalog.data[1], id: 'other-limited-model', max_images: 20 }])
    vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('fixture-token')
    // One durable object may appear several times in the provider's request.
    const { png, attachment } = installGatewayImage(context)
    const image = { type: 'image' as const, attachment }
    const current = createUserMessage({ source: { kind: 'user' }, content: [image] })
    const callId = ToolCallId('read-image')
    const messages = count === 1 ? [current] : [
      createUserMessage({
        source: { kind: 'user' },
        content: Array.from({ length: count - 2 }, (_, index) => index < offloaded ? { ...image, offloaded: true as const } : image),
      }),
      createAssistantMessage({
        source: { provider: INSIGHT_MODEL_PROVIDER, model },
        content: [{ type: 'tool-call', id: callId, name: 'read_image', arguments: '{}' }],
      }),
      createToolResultMessage({ callId, isError: false, content: [image] }),
      current,
    ]
    const finish = await finishOf(context.llm.stream({ provider: INSIGHT_MODEL_PROVIDER, model, messages }))
    expect(finish).toEqual({ kind: 'stop' })
    expect(requests).toHaveLength(1)
    const parts = requests[0]!.body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
    const urls = parts.filter(part => part.type === 'image_url').map(part => part.image_url?.url)
    expect(urls).toEqual(Array.from({ length: count - offloaded }, () => `data:image/png;base64,${png.toString('base64')}`))
  })

  it('binds each pending stream token request to its own abort signal', async () => {
    const { adapter, context, transport } = await fixture()
    const warn = vi.spyOn(context.logger, 'warn').mockImplementation(() => undefined)
    const first = new AbortController()
    const second = new AbortController()
    const pendingFirst = adapter.stream({ provider: INSIGHT_MODEL_PROVIDER, model: INSIGHT_MODEL_ID, messages: [], signal: first.signal })
      [Symbol.asyncIterator]().next()
    const pendingSecond = adapter.stream({ provider: INSIGHT_MODEL_PROVIDER, model: INSIGHT_MODEL_ID, messages: [], signal: second.signal })
      [Symbol.asyncIterator]().next()
    await vi.waitFor(() => { expect(accountRequests(transport)).toHaveLength(2) })
    const [firstRequest, secondRequest] = accountRequests(transport)
    first.abort()
    await expect(pendingFirst).rejects.toMatchObject({ name: 'LlmError', code: 'ABORTED' } satisfies Partial<LlmError>)
    expect(transport.sent.at(-1)).toEqual({ kind: 'insight-account-cancel', requestId: firstRequest!.requestId })
    expect(transport.sent.some(message => message.kind === 'insight-account-cancel' && message.requestId === secondRequest!.requestId)).toBe(false)
    second.abort()
    await expect(pendingSecond).rejects.toMatchObject({ name: 'LlmError', code: 'ABORTED' } satisfies Partial<LlmError>)
    expect(warn).not.toHaveBeenCalled()
  })

  it('adds a redacted account-token diagnostic without changing its LLM failure', async () => {
    const { adapter, transport } = await fixture()
    const pending = adapter.stream({
      provider: INSIGHT_MODEL_PROVIDER,
      model: INSIGHT_MODEL_ID,
      messages: [],
      sessionId: 'session-diagnostic' as never,
    })[Symbol.asyncIterator]().next()
    await vi.waitFor(() => { expect(accountRequests(transport)).toHaveLength(1) })
    transport.fail(accountRequests(transport)[0]!.requestId, 'unavailable')

    await expect(pending).rejects.toMatchObject({ code: 'TRANSPORT' } satisfies Partial<LlmError>)
    await expect(pending).rejects.toThrow('source=account-token')
  })

  it('adds a redacted diagnostic to PiAi in-band failures', async () => {
    const privateRequestValue = 'https://private.example/stream?token=private-token'
    const stream = vi.spyOn(PiAiAdapter.prototype, 'stream').mockImplementation(() => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<StreamChunk> {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              code: 'TRANSPORT',
              message: 'provider failed',
              status: 503,
            },
          },
        }
      },
    }))
    try {
      const { adapter } = await fixture()
      const iterator = adapter.stream({
        provider: INSIGHT_MODEL_PROVIDER,
        model: INSIGHT_MODEL_ID,
        messages: [],
        sessionId: privateRequestValue as never,
      })[Symbol.asyncIterator]()

      const result = await iterator.next()
      expect(result).toMatchObject({
        done: false,
        value: { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', status: 503 } } },
      })
      const output = JSON.stringify(result)
      expect(output).toContain('source=model-stream')
      for (const privateValue of [privateRequestValue, 'private-token']) {
        expect(output).not.toContain(privateValue)
      }
    } finally {
      stream.mockRestore()
    }
  })

  it('does not replace a provider failure when diagnostic fields throw', async () => {
    const failure = new Error('provider failure')
    Object.defineProperty(failure, 'cause', { get: () => { throw new Error('diagnostic getter') } })
    const stream = vi.spyOn(PiAiAdapter.prototype, 'stream').mockImplementation(() => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<StreamChunk> {
        throw failure
      },
    }))
    try {
      const { adapter } = await fixture()
      const pending = adapter.stream({ provider: INSIGHT_MODEL_PROVIDER, model: INSIGHT_MODEL_ID, messages: [] })
        [Symbol.asyncIterator]().next()
      await expect(pending).rejects.toMatchObject({ code: 'UNKNOWN' } satisfies Partial<LlmError>)
      await expect(pending).rejects.toThrow(/^provider failure \[Insight Gateway source=model-stream traceId=[0-9a-f-]{36}\]$/)
    } finally {
      stream.mockRestore()
    }
  })

  it('keeps in-band and thrown provider outcomes without a logger', async () => {
    const failure = new Error('provider failure')
    let calls = 0
    const stream = vi.spyOn(PiAiAdapter.prototype, 'stream').mockImplementation(() => ({
      async *[Symbol.asyncIterator](): AsyncGenerator<StreamChunk> {
        calls += 1
        if (calls === 2) throw failure
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'provider failure' } } }
      },
    }))
    try {
      const { adapter } = await fixture()
      const first = adapter.stream({ provider: INSIGHT_MODEL_PROVIDER, model: INSIGHT_MODEL_ID, messages: [] })
        [Symbol.asyncIterator]().next()
      await expect(first).resolves.toMatchObject({
        done: false,
        value: { type: 'finish', reason: { kind: 'error' } },
      })
      const second = adapter.stream({ provider: INSIGHT_MODEL_PROVIDER, model: INSIGHT_MODEL_ID, messages: [] })
        [Symbol.asyncIterator]().next()
      await expect(second).rejects.toMatchObject({ code: 'UNKNOWN' } satisfies Partial<LlmError>)
      await expect(second).rejects.toThrow('source=model-stream')
    } finally {
      stream.mockRestore()
    }
  })

  it('uses the dispatched stream signal after model preparation', async () => {
    const { adapter, transport } = await fixture()
    const prepared = await adapter.prepareCall(INSIGHT_MODEL_PROVIDER, INSIGHT_MODEL_ID)
    const controller = new AbortController()
    const pending = prepared.stream({
      provider: INSIGHT_MODEL_PROVIDER,
      model: INSIGHT_MODEL_ID,
      messages: [],
      signal: controller.signal,
    })[Symbol.asyncIterator]().next()
    await vi.waitFor(() => { expect(accountRequests(transport)).toHaveLength(1) })
    const request = accountRequests(transport)[0]!
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'LlmError', code: 'ABORTED' } satisfies Partial<LlmError>)
    expect(transport.sent.at(-1)).toEqual({ kind: 'insight-account-cancel', requestId: request.requestId })
  })

  it('cancels a pending Main token request and waits for it before gateway disposal settles', async () => {
    const { adapter, transport } = await fixture()
    const pending = adapter.stream({
      provider: INSIGHT_MODEL_PROVIDER,
      model: INSIGHT_MODEL_ID,
      messages: [],
    })[Symbol.asyncIterator]().next()
    await vi.waitFor(() => { expect(accountRequests(transport)).toHaveLength(1) })
    const request = accountRequests(transport)[0]!

    const disposing = adapter.dispose()
    await expect(pending).rejects.toMatchObject({ name: 'LlmError', code: 'ABORTED' } satisfies Partial<LlmError>)
    await disposing
    expect(transport.sent).toContainEqual({ kind: 'insight-account-cancel', requestId: request.requestId })
    await expect(adapter.listModels(INSIGHT_MODEL_PROVIDER)).rejects.toMatchObject({ code: 'ABORTED' } satisfies Partial<LlmError>)
  })

  it('exposes model hints only on the owner connection and keeps its account token in the Host', async () => {
    const context = new Context()
    contexts.push(context)
    await context.plugin(LlmRuntime)
    await prepareIntegrationContext(context)
    const restore = installProcessTransport(new AccountTransport())
    onTestFinished(() => { restore(); vi.unstubAllGlobals() })
    type Access = (method: string, model: unknown, signal: AbortSignal, peer: { principal: { kind: string } }) => Promise<unknown>
    const handle = vi.fn((_channel: string, _handler: Access) => () => Promise.resolve())
    context.provide('connection', { rpc: { handle } } as never)
    if (context.get('webServer') === undefined) context.provide('webServer', {} as never)
    const plugin = context.plugin(Integration, {
      serviceEnvironment: 'test', requestTimeoutMs: 10_000, imageOffloadCountQuantum: 10,
      skillProxyMaxActiveRequests: 8, skillProxyMaxBufferedRequestBytes: 16_777_216, skillProxyRequestTimeoutMs: 1_250_000,
    })
    await plugin
    await vi.waitFor(() => expect(handle).toHaveBeenCalledExactlyOnceWith('/insight-models', expect.any(Function)))
    const handler = handle.mock.calls[0]![1]
    const invoke = (model: unknown, kind = 'owner', method = 'access') =>
      handler(method, model, new AbortController().signal, { principal: { kind } })
    const token = vi.spyOn(context.insightAccount, 'getAccessToken').mockResolvedValue('only-for-test')
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init)
      if (request.url !== catalogUrl) throw new Error('Unexpected network request')
      return Response.json(catalog)
    })
    vi.stubGlobal('fetch', fetch)
    await expect(invoke(QWEN_MODEL_ID, 'viewer')).resolves.toMatchObject({ ok: false })
    await expect(invoke(QWEN_MODEL_ID, 'owner', 'other')).resolves.toMatchObject({ ok: false })
    await expect(invoke({ model: QWEN_MODEL_ID })).resolves.toMatchObject({ ok: false })
    expect(token).not.toHaveBeenCalled()
    await context.llm.listModels(INSIGHT_MODEL_PROVIDER)
    await expect(invoke('deepseek-v4-flash')).resolves.toEqual({ ok: true, value: 'allowed' })
    expect(fetch).toHaveBeenCalledTimes(1)
    await plugin.dispose()
  })

  it('unloads the production registration before removing its Account service', async () => {
    const context = new Context()
    contexts.push(context)
    await context.plugin(LlmRuntime)
    await prepareIntegrationContext(context)
    const transport = new AccountTransport()
    const restoreProcessTransport = installProcessTransport(transport)
    try {
      const integrationFiber = context.plugin(Integration, {
        requestTimeoutMs: 10_000, imageOffloadCountQuantum: 10,
        serviceEnvironment: 'test',
        skillProxyMaxActiveRequests: 8,
        skillProxyMaxBufferedRequestBytes: 16_777_216,
        skillProxyRequestTimeoutMs: 1_250_000,
      })
      await integrationFiber
      await vi.waitFor(() => {
        expect(context.llm.listProviders()).toContainEqual(expect.objectContaining({ id: INSIGHT_MODEL_PROVIDER }))
        expect(context.insightAccount).toBeInstanceOf(InsightAccount)
      })
      expect(context.shellEnv.collect({} as never)).toMatchObject({ DSH_SKILL_PROXY_NODE: process.execPath })
      const pending = context.llm.listModels(INSIGHT_MODEL_PROVIDER)
      await vi.waitFor(() => { expect(accountRequests(transport)).toHaveLength(1) })
      const request = accountRequests(transport)[0]!

      const cancelled = expect(pending).rejects.toMatchObject({ code: 'ABORTED' } satisfies Partial<LlmError>)
      await integrationFiber.dispose()
      await cancelled
      expect(transport.sent).toContainEqual({ kind: 'insight-account-cancel', requestId: request.requestId })
      expect(context.llm.listProviders()).not.toContainEqual(expect.objectContaining({ id: INSIGHT_MODEL_PROVIDER }))
      expect(context.get('insightAccount')).toBeUndefined()
    } finally {
      restoreProcessTransport()
    }
  })

  it('aborts pending default-model discovery when the production integration unloads during startup', async () => {
    const context = new Context()
    contexts.push(context)
    await context.plugin(LlmRuntime)
    await prepareIntegrationContext(context)
    const restoreProcessTransport = installProcessTransport(new AccountTransport())
    const token = vi.spyOn(InsightAccount.prototype, 'getAccessToken').mockResolvedValue('fixture-token')
    const pendingResponse = Promise.withResolvers<Response>()
    let requestSignal: AbortSignal | undefined
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url !== catalogUrl) throw new Error('Unexpected gateway request')
      requestSignal = init?.signal ?? undefined
      if (requestSignal === undefined) throw new Error('Catalog request has no signal')
      requestSignal.addEventListener('abort', () => {
        pendingResponse.reject(new DOMException('aborted', 'AbortError'))
      }, { once: true })
      return await pendingResponse.promise
    }))
    try {
      const integration = context.plugin(Integration, {
        gatewayDefaultModel: true, modelSelection: {},
        requestTimeoutMs: 10_000, imageOffloadCountQuantum: 10, serviceEnvironment: 'test', skillProxyMaxActiveRequests: 8,
        skillProxyMaxBufferedRequestBytes: 16_777_216, skillProxyRequestTimeoutMs: 1_250_000,
      })
      const startup = Promise.resolve(integration).then(() => 'loaded', () => 'cancelled')
      await vi.waitFor(() => { expect(requestSignal).toBeDefined() })
      let stopped = false
      const disposing = integration.dispose().then(() => { stopped = true })
      await vi.waitFor(() => {
        expect(requestSignal?.aborted).toBe(true)
        expect(stopped).toBe(true)
      })
      await disposing
      await startup
      expect(context.get('agentDefaultModel')).toBeUndefined()
      expect(context.llm.listProviders()).not.toContainEqual(expect.objectContaining({ id: INSIGHT_MODEL_PROVIDER }))
    } finally {
      token.mockRestore()
      pendingResponse.resolve(Response.json(catalog))
      vi.unstubAllGlobals()
      restoreProcessTransport()
    }
  })

  it('fails startup and rolls back when Desktop Main IPC is unavailable', async () => {
    const context = new Context()
    contexts.push(context)
    await context.plugin(LlmRuntime)
    await prepareIntegrationContext(context)
    const restoreProcessTransport = installUnavailableProcessTransport()
    try {
      const integrationFiber = context.plugin(Integration, {
        requestTimeoutMs: 10_000, imageOffloadCountQuantum: 10,
        serviceEnvironment: 'test',
        skillProxyMaxActiveRequests: 8,
        skillProxyMaxBufferedRequestBytes: 16_777_216,
        skillProxyRequestTimeoutMs: 1_250_000,
      })
      await expect(integrationFiber).rejects.toThrow('requires a connected Desktop Main IPC channel')
      expect(context.llm.listProviders()).not.toContainEqual(expect.objectContaining({ id: INSIGHT_MODEL_PROVIDER }))
      expect(context.get('insightAccount')).toBeUndefined()
    } finally {
      restoreProcessTransport()
    }
  })

  it('closes an active upstream request when its consumer pauses after a yielded chunk', async () => {
    const upstreamStarted = Promise.withResolvers<undefined>()
    const upstreamAborted = Promise.withResolvers<undefined>()
    const encoder = new TextEncoder()
    const fetchStub: typeof fetch = async (_input, init) => {
      const signal = init?.signal
      if (!(signal instanceof AbortSignal)) throw new Error('Gateway request must carry an abort signal.')
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          signal.addEventListener('abort', () => {
            controller.close()
            upstreamAborted.resolve(undefined)
          }, { once: true })
          controller.enqueue(encoder.encode('data: {"id":"chatcmpl-test","object":"chat.completion.chunk","created":0,"model":"deepseek-flash","choices":[{"index":0,"delta":{"role":"assistant","content":"hello"},"finish_reason":null}]}\n\n'))
          upstreamStarted.resolve(undefined)
        },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    vi.stubGlobal('fetch', fetchStub)
    try {
      const { adapter, context, transport } = await fixture()
      const iterator = adapter.stream({
        provider: INSIGHT_MODEL_PROVIDER,
        model: INSIGHT_MODEL_ID,
        messages: [],
      })[Symbol.asyncIterator]()
      const first = iterator.next()
      await vi.waitFor(() => { expect(accountRequests(transport)).toHaveLength(1) })
      transport.respond(accountRequests(transport)[0]!.requestId, 'account-token')
      await upstreamStarted.promise
      await expect(first).resolves.toMatchObject({ done: false })

      const disposing = context.fiber.dispose()
      await upstreamAborted.promise
      await disposing
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
