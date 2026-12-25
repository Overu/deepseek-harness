/** Authenticated transport for the local skill proxy. */
import { InsightHttpClient, InsightRequestNotSentError } from '../shared/http-client.ts'
import { InsightAccountAccessError } from './account-service.ts'

/** Stable errors the local proxy may expose to a skill process. */
export class InsightSkillProxyError extends Error {
  /**
   * @param status - HTTP status safe for the local client.
   * @param code - Stable non-sensitive error code.
   * @param options - Optional internal cause, never returned to the client.
   */
  constructor(readonly status: number, readonly code: string, options?: ErrorOptions) {
    super(code, options)
    this.name = 'InsightSkillProxyError'
  }
}

/** Host-only account capability used for one outbound proxy call. */
export interface InsightSkillProxyAccount {
  /** Return the current access token, cancelling the Main request with the caller. */
  getAccessToken(signal?: AbortSignal): Promise<string>
}

/** Send one protocol-validated skill proxy request without replaying it. */
export type InsightSkillProxyRequest = (path: string, init: RequestInit) => Promise<Response>

/** Read only a bounded structured upstream failure without returning its body to local callers. */
async function proxyErrorCode(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader()
  if (reader === undefined) return undefined
  try {
    const chunks: Uint8Array[] = []
    let bytes = 0
    while (true) {
      const item = await reader.read()
      if (item.done) break
      bytes += item.value.byteLength
      if (bytes > 16 * 1024) return undefined
      chunks.push(item.value)
    }
    const body: unknown = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)))
    const record = typeof body === 'object' && body !== null ? body as Record<string, unknown> : undefined
    const nested = typeof record?.error === 'object' && record.error !== null ? record.error as Record<string, unknown> : undefined
    const detail = typeof record?.detail === 'object' && record.detail !== null ? record.detail as Record<string, unknown> : undefined
    const code = record?.code ?? nested?.code ?? detail?.code
    return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,127}$/u.test(code) ? code : undefined
  } catch {
    return undefined
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

/** Build the fixed service-plane request function without retaining account tokens.
 * @param baseUrl - HTTPS enterprise service base including its gateway path.
 * @param account - Current Host account token capability.
 * @param transport - Fetch implementation, replaceable for protocol tests.
 * @returns A one-operation authenticated skill proxy request function.
 */
export function createInsightSkillProxyRequest(
  baseUrl: string,
  account: InsightSkillProxyAccount,
  transport: typeof fetch = fetch,
): InsightSkillProxyRequest {
  const http = new InsightHttpClient({
    baseUrl, transport,
    getAccessToken: signal => account.getAccessToken(signal),
    prepareHeaders(headers, token) { headers.set('authorization', `Bearer ${token}`) },
  })
  return async (path, init) => {
    if (!/^\/api\/skill-proxy\/[a-z][a-z0-9-]{0,63}$/u.test(path) || init.method !== 'POST') {
      throw new InsightSkillProxyError(400, 'INVALID_PROXY_REQUEST')
    }
    let response: Response
    try {
      response = await http.request(path, {
        method: 'POST',
        ...(init.body === undefined ? {} : { body: init.body }),
        ...(init.signal === undefined ? {} : { signal: init.signal }),
        headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
      })
    } catch (error) {
      if (error instanceof InsightRequestNotSentError) {
        const { cause } = error
        if (init.signal?.aborted) throw new InsightSkillProxyError(503, 'SKILL_PROXY_NOT_SUBMITTED', { cause })
        if (cause === undefined || cause instanceof InsightAccountAccessError && ['expired', 'disposed'].includes(cause.reason)) {
          throw new InsightSkillProxyError(401, 'LOGIN_REQUIRED')
        }
        throw new InsightSkillProxyError(503, 'SKILL_PROXY_AUTH_UNAVAILABLE', { cause })
      }
      // fetch() may have transmitted the paid operation before reporting a
      // disconnect. This transport is deliberately never retried.
      throw new InsightSkillProxyError(502, 'SKILL_PROXY_OUTCOME_UNKNOWN', { cause: error })
    }
    if (!response.ok || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
      const code = await proxyErrorCode(response)
      if (response.status === 401 || code === 'USER_NOT_LOGIN' || code === 'LOGIN_REQUIRED') {
        throw new InsightSkillProxyError(401, 'LOGIN_REQUIRED')
      }
      const safe = code !== undefined && /^(SKILL_|INVALID_|CLIENT_|MEDIA_|MESSAGES_|SIGNED_)[A-Z0-9_]{1,70}$/u.test(code)
      throw new InsightSkillProxyError(response.ok ? 502 : response.status,
        safe ? code : response.ok ? 'SKILL_PROXY_PROTOCOL_MISMATCH' : 'SKILL_PROXY_FAILED')
    }
    return response
  }
}
