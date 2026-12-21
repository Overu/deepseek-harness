/** HTTPS requests to a fixed Insight service, shared by Desktop Main and Host. */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Service-owned credentials and transport. No token is cached between requests. */
export interface InsightHttpClientOptions {
  /** Trusted HTTPS origin, optionally including a service path prefix. */
  readonly baseUrl: string
  /** Read the current account credential with the request's cancellation signal. */
  getAccessToken(signal?: AbortSignal): string | undefined | Promise<string | undefined>
  /** Only the login service accepts requests before an account exists. */
  readonly allowAnonymous?: boolean
  /** Adapt the default token header for an authenticated request. Failure prevents dispatch. */
  prepareHeaders?(headers: Headers, token: string): void | Promise<void>
  /** Desktop session transport or a test transport. Defaults to the Host fetch implementation. */
  readonly transport?: (url: string, init: RequestInit) => Promise<Response>
}

/** Preparation failed before the transport could submit the operation. */
export class InsightRequestNotSentError extends HarnessError {
  /** @param cause - Local failure, omitted when the account has no token. */
  constructor(cause?: unknown) {
    super('Insight request was not sent.', 'INSIGHT_REQUEST_NOT_SENT', { cause })
  }
}

/** One service's request policy. Only the transport can submit an operation, at most once. */
export class InsightHttpClient {
  /** Credential-free headers for SDKs that own their request transport and authentication. */
  static readonly commonHeaders: Readonly<Record<string, string>> = Object.freeze({
    // 'X-insight-Biz-Line': 'd-line',
  })

  private readonly base: URL

  /** @param options - Service destination, account source and protocol-specific header policy. */
  constructor(private readonly options: InsightHttpClientOptions) {
    const base = new URL(options.baseUrl)
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
      throw new HarnessError('Invalid Insight service URL.', 'INSIGHT_SERVICE_URL_INVALID')
    }
    base.pathname = base.pathname.replace(/\/+$/u, '') + '/'
    this.base = base
  }

  /**
   * Resolve a single credential for an SDK that owns its authentication protocol.
   * @param signal - Cancels account lookup.
   * @returns The current token, or undefined for an anonymous login request.
   */
  async accessToken(signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted()
    const token = await this.options.getAccessToken(signal)
    signal?.throwIfAborted()
    if (token) return token
    if (this.options.allowAnonymous) return undefined
    throw new InsightRequestNotSentError()
  }

  /**
   * Build fresh headers for one request, including SDKs that supply their own transport.
   * @param signal - Cancels credential lookup.
   * @param custom - Request headers. Only the service policy can set authentication.
   * @returns The finalized headers with case-insensitive overrides applied.
   */
  async headers(signal?: AbortSignal, custom?: HeadersInit): Promise<Record<string, string>> {
    const headers = new Headers(custom)
    headers.delete('token')
    headers.delete('authorization')
    headers.delete('x-api-key')
    const token = await this.accessToken(signal)
    if (token) {
      headers.set('token', token)
      await this.options.prepareHeaders?.(headers, token)
      signal?.throwIfAborted()
    }
    headers.delete('X-insight-Biz-Line')
    for (const [name, value] of Object.entries(InsightHttpClient.commonHeaders)) headers.set(name, value)
    return Object.fromEntries(headers)
  }

  /**
   * Send a single request under the configured service prefix without following redirects.
   * @param path - Service-relative path beginning with a slash, optionally including a query.
   * @param options - Fetch options. An optional transport timeout starts after credential lookup.
   * @returns The unconsumed response. Transport failures may have reached the service.
   * @throws InsightRequestNotSentError if preparation fails before dispatch.
   */
  async request(path: string, options: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
    const { timeoutMs, ...init } = options
    let url: URL
    let headers: Record<string, string>
    try {
      url = new URL(`.${path}`, this.base)
      if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.includes('#')
        || url.origin !== this.base.origin || !url.pathname.startsWith(this.base.pathname) || url.username || url.password) {
        throw new HarnessError('Invalid Insight service path.', 'INSIGHT_SERVICE_PATH_INVALID')
      }
      headers = await this.headers(init.signal ?? undefined, init.headers)
      init.signal?.throwIfAborted()
      if (timeoutMs !== undefined) {
        const deadline = AbortSignal.timeout(timeoutMs)
        init.signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline
      }
    } catch (error) {
      if (error instanceof InsightRequestNotSentError) throw error
      throw new InsightRequestNotSentError(error)
    }
    const transport = this.options.transport ?? fetch
    return transport(url.href, { ...init, headers, redirect: 'error' })
  }
}
