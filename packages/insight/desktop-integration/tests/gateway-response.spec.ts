/** Gateway permission headers belong to the last response of one model request. */
import { createAssistantMessageEventStream, fauxProvider, normalizeContext } from '@earendil-works/pi-ai'
import type { Provider, SimpleStreamOptions } from '@earendil-works/pi-ai'
import { resolveAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek'
import type { ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { expect, it, vi } from 'vitest'
import { trackGatewayResponse } from '../src/host/gateway-response.ts'

function fixture() {
  const { provider, getModel } = fauxProvider()
  const model = getModel()
  const streamSimple = vi.fn<Provider['streamSimple']>(() => createAssistantMessageEventStream())
  const profile: ResolvedPiAiProviderProfile = {
    provider: provider.id, displayName: provider.name, piProvider: { ...provider, streamSimple },
    streamIdleTimeoutMs: 1000, maxRequestImageBytes: 1024, maxRequestImages: 1,
    imageOffloadCountQuantum: 1, requestImageBudgetCount: 1, requestImagePixelBudget: 1024,
    retryPolicy: resolveAdapterOptions({}).retryPolicy, modelErrors: new Map(), configuredMaxTokens: new Map(),
  }
  const profiles = new Map([[provider.id, profile]])
  const start = (options?: SimpleStreamOptions) => {
    const request = trackGatewayResponse(profiles)
    const scoped = request.profiles?.get(provider.id)?.piProvider
    if (scoped === undefined) throw new Error('Missing request provider')
    scoped.streamSimple(model, normalizeContext({ messages: [] }), options)
    const forwarded = streamSimple.mock.lastCall?.[2]
    if (forwarded?.onResponse === undefined) throw new Error('Missing response handler')
    return { denied: request.denied, onResponse: forwarded.onResponse, onPayload: forwarded.onPayload }
  }
  return { model, start }
}

const denial = { status: 403, headers: { 'X-Insight-Model-Access': 'denied' } }

it('isolates simultaneous calls sharing a gateway profile and uses the final response on retry', async () => {
  const { model, start } = fixture()
  const first = start()
  const second = start()
  expect(first.denied()).toBe(false)
  await first.onResponse(denial, model)
  await second.onResponse({ status: 403, headers: {} }, model)
  expect(first.denied()).toBe(true)
  expect(second.denied()).toBe(false)
  await first.onResponse({ ...denial, status: 200 }, model)
  await second.onResponse(denial, model)
  expect(first.denied()).toBe(false)
  expect(second.denied()).toBe(true)
  await second.onResponse({ status: 403, headers: { 'x-insight-model-access': 'other' } }, model)
  expect(second.denied()).toBe(false)
})

it('forwards the response callback and preserves payload processing', async () => {
  const { model, start } = fixture()
  const completion = Promise.resolve()
  const onResponse = vi.fn(() => completion)
  const onPayload = vi.fn((payload: unknown) => payload)
  const request = start({ onResponse, onPayload })
  expect(request.onPayload).toBe(onPayload)
  expect(request.onResponse(denial, model)).toBe(completion)
  await completion
  expect(onResponse).toHaveBeenCalledExactlyOnceWith(denial, model)
  expect(request.denied()).toBe(true)
})

it('keeps a missing model profile unavailable', () => {
  const request = trackGatewayResponse(undefined)
  expect(request.profiles).toBeUndefined()
  expect(request.denied()).toBe(false)
})
