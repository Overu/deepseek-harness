/** Insight-owned authenticated web-search provider. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-web'
import { DeepSeekSearchProvider, type DeepSeekSearchProviderOptions } from '@deepseek-ai/dsh-web-search-deepseek'
import type { WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web'
import type { AuthEnvironment } from '../shared/auth-contracts.ts'
import { InsightHttpClient, InsightRequestNotSentError } from '../shared/http-client.ts'
import { desktopServiceEnvironment } from '../shared/service-environment.ts'

/** The product search provider has its own id so DSH selection stays explicit. */
export const INSIGHT_WEB_SEARCH_PROVIDER = 'insight-enterprise-search'

/** Main-owned account capability required by product network providers. */
export interface InsightAccessTokenSource {
  /** Read a current account token without persisting it in the caller. */
  getAccessToken(signal?: AbortSignal): Promise<string>
}

/** Product search provider together with the lifecycle of its in-flight calls. */
export interface InsightWebSearchService {
  /** Provider registered with the public DSH Web registry. */
  readonly provider: WebSearchProvider
  /** Abort admitted requests and wait for their provider work to settle. */
  dispose(): Promise<void>
}

/**
 * Create the fixed Insight search provider.
 *
 * The upstream provider owns the Anthropic request protocol and cancellation
 * handling. Insight Gateway receives the user token as Bearer and `x-api-key`
 * authentication. The provider passes each search's signal to the authorization
 * callback and never retains the token between requests.
 * @param ctx - Context that records the model-visible auxiliary request.
 * @param environment - Product-selected backend environment.
 * @param account - Host-only Main account capability.
 * @returns provider suitable for `ctx.web.registerSearchProvider()`.
 */
export function createInsightWebSearchProvider(
  ctx: Context,
  environment: AuthEnvironment,
  account: InsightAccessTokenSource,
): WebSearchProvider {
  return createInsightWebSearchService(ctx, environment, account).provider
}

/**
 * Create the product search provider with an explicit teardown operation.
 * @param ctx - Context that records the model-visible auxiliary request.
 * @param environment - Product-selected backend environment.
 * @param account - Host-only Main account capability.
 * @returns provider registration value plus its abort-and-drain lifecycle.
 */
export function createInsightWebSearchService(
  ctx: Context,
  environment: AuthEnvironment,
  account: InsightAccessTokenSource,
): InsightWebSearchService {
  const service = desktopServiceEnvironment(environment)
  const lifetime = new AbortController()
  const operations = new Set<Promise<void>>()
  let closed = false
  const baseURL = service.modelBaseUrl.replace(/\/$/u, '')
  const http = new InsightHttpClient({
    baseUrl: baseURL,
    getAccessToken: signal => account.getAccessToken(signal),
    prepareHeaders(headers, token) {
      headers.delete('token')
      headers.set('authorization', `Bearer ${token}`)
      headers.set('x-api-key', token)
    },
  })
  const search = new DeepSeekSearchProvider((): DeepSeekSearchProviderOptions => ({
    baseURL,
    authorize: async (endpoint, signal) => {
      if (endpoint !== `${baseURL}/messages`) return undefined
      try {
        return { kind: 'api-key', headers: await http.headers(signal) }
      } catch (error) {
        if (error instanceof InsightRequestNotSentError) return undefined
        throw error
      }
    },
    model: 'enterprise-search',
    apiVersion: '2023-06-01',
    maxTokens: 4096,
    maxUses: 5,
    recordRequest: (request) => {
      ctx.get('agents')?.currentInitiator()?.session.append('web/deepseek-search-llm-request', request)
    },
  }))
  const provider: WebSearchProvider = {
    id: INSIGHT_WEB_SEARCH_PROVIDER,
    available: () => search.available(),
    ready: () => Promise.resolve(true),
    search: async (request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> => {
      if (closed) throw new Error('Insight enterprise search is stopping')
      const requestSignal = signal === undefined ? lifetime.signal : AbortSignal.any([signal, lifetime.signal])
      const operation = search.search(request, requestSignal)
      const settled = operation.then(() => undefined, () => undefined)
      operations.add(settled)
      void settled.finally(() => { operations.delete(settled) })
      return await operation
    },
  }
  return {
    provider,
    async dispose(): Promise<void> {
      if (closed) return
      closed = true
      lifetime.abort()
      await Promise.all([...operations])
    },
  }
}
