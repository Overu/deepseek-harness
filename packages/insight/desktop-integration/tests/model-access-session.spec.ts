/** Session history and manual recovery when the Gateway revokes a selected model. */
import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { INSIGHT_MODEL_PROVIDER, InsightGatewayAdapter } from '../src/host/model-gateway.ts'
import { desktopServiceEnvironment } from '../src/shared/service-environment.ts'
import { installGatewayImage } from './fixtures/gateway-image.ts'

const scenarios = ['still listed', 'missing at startup', 'removed by polling'] as const

it.each(scenarios)('retains a denied prompt and image without automatic replay (Astra %s)', async (scenario) => {
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
  })
  await mountAgentLoopTestDependencies(ctx)
  const { attachment } = installGatewayImage(ctx)
  const provider = INSIGHT_MODEL_PROVIDER
  const adapter = new InsightGatewayAdapter(ctx, 'test', { getAccessToken: async () => 'fixture-token' }, 10)
  ctx.effect(() => {
    const unregister = ctx.llm.registerAdapter([provider], adapter)
    return async () => {
      unregister()
      await adapter.dispose()
    }
  }, 'test: Insight model access')

  const fixture = new URL('./fixtures/model-catalog.json', import.meta.url)
  const { data: [base, template] } = JSON.parse(readFileSync(fixture, 'utf8')) as {
    data: [{ id: string }, Record<string, unknown>]
  }
  const astra = { ...template, id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', api: 'openai-responses', compat: {} }
  const gateway = desktopServiceEnvironment('test').modelBaseUrl
  const calls: string[] = []
  const checks: string[] = []
  let visible = scenario !== 'missing at startup'
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    if (request.url === `${gateway}/models`) {
      return Response.json({ object: 'list', data: visible ? [base, astra] : [base] })
    }
    const { model } = await request.json() as { model: string }
    if (request.url === `${gateway}/models/check-access`) checks.push(model)
    else calls.push(model)
    if (request.url === `${gateway}/responses` || request.url === `${gateway}/models/check-access`) {
      return Response.json({ detail: { code: 'MODEL_ACCESS_DENIED' } }, {
        status: 403, headers: { 'X-Insight-Model-Access': 'denied' },
      })
    }
    if (request.url !== `${gateway}/chat/completions`) throw new Error('Unexpected Gateway route')
    const choice = { index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }
    const reply = { id: 'reply', model, choices: [choice] }
    return new Response(`data: ${JSON.stringify(reply)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    })
  }))

  await adapter.listModels(provider)
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('insight-access-revoked'), {
    provider, model: astra.id, reasoningEffort: ReasoningEffortId('high'),
  })
  visible = false
  if (scenario === 'removed by polling') {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    adapter.startCatalogRefresh(300_000)
    await vi.advanceTimersByTimeAsync(300_000)
    expect((await adapter.listModels(provider)).map(model => model.id)).toEqual([base.id])
    expect(agent.model.current()?.model).toBe(astra.id)
    expect(checks).toEqual([])
    expect(calls).toEqual([])
  }
  const first = createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: 'Original request' }, { type: 'image', attachment }],
  })
  agent.followup(first)
  await agent.whenIdle()

  const failed = await agent.session.readEvents()
  const queued = failed.flatMap(event => event.type === 'agent/inbox/spliced' ? event.data.inserted : [])
  expect(queued.map(item => item.id)).toEqual([first.id])
  expect(failed.find(event => event.type === 'user/message' && event.data.id === first.id)?.data)
    .toMatchObject({ content: first.content })
  expect(failed.filter(event => event.type === 'assistant/attempt')).toHaveLength(1)
  expect(failed.find(event => event.type === 'turn/end')?.data.reason).toMatchObject({
    kind: 'error', error: { code: 'MODEL_ACCESS_DENIED', status: 403, message: '当前模型已无使用权限，请重新选择模型' },
  })
  expect(agent.inbox.nextTurn).toEqual([])
  expect(agent.inbox.nextStep).toEqual([])
  const expected = scenario === 'still listed' ? [astra.id] : []
  expect(checks).toEqual(scenario === 'still listed' ? [] : [astra.id])
  expect(calls).toEqual(expected)

  agent.model.select({ provider, model: base.id })
  await agent.whenIdle()
  expect(agent.model.current()?.model).toBe(base.id)
  expect(calls).toEqual(expected)

  const second = createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue with the selected model' }],
  })
  agent.followup(second)
  await agent.whenIdle()
  expect(calls).toEqual([...expected, base.id])
  const events = await agent.session.readEvents()
  expect(events.flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user'
    ? [event.data.id] : [])).toEqual([first.id, second.id])
  const endings = events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind)
  expect(endings).toEqual(['error', 'completed'])
})
