/** Managed Insight Gateway models backed by the Desktop Main-owned account token. */
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { isDeepStrictEqual } from 'node:util'
import z from 'zod'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'
import type { Api, Model, Provider, ProviderStreams, ThinkingLevelMap } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError, LlmAdapter, LlmError, ReasoningEffortId, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  ResolvedRetryPolicy,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type { ImageAttachmentRef, ImageRequestTarget } from '@deepseek-ai/dsh-attachment'
import { resolveAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek'
import {
  PiAiAdapter,
  Config as PiAiConfig,
} from '@deepseek-ai/dsh-llm-pi-ai'
import type { PiAiAdapterOptions, ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '../host.ts'
import type { AuthEnvironment } from '../shared/auth-contracts.ts'
import { InsightHttpClient, InsightRequestNotSentError } from '../shared/http-client.ts'
import { desktopServiceEnvironment } from '../shared/service-environment.ts'
import { InsightAccountAccessError } from './account-service.ts'
import { trackGatewayResponse } from './gateway-response.ts'

/** The fixed provider route exposed by Insight Desktop. */
export const INSIGHT_MODEL_PROVIDER = 'yinsai-gateway'

const accessDenied = {
  code: 'MODEL_ACCESS_DENIED', status: 403, message: '当前模型已无使用权限，请重新选择模型',
} as const
const deniedFinish = { type: 'finish', reason: { kind: 'error', failure: accessDenied } } as const satisfies StreamChunk
const accessResponse = z.object({ allowed: z.literal(true), model: z.string().min(1) })

const reasoningEffortSchema = z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

const commonCompat = {
  supportsDeveloperRole: z.boolean().optional(),
  supportsStrictMode: z.boolean().optional(),
  promptCacheKeyMode: z.enum(['auto', 'enabled', 'disabled']).optional(),
  supportsLongCacheRetention: z.boolean().optional(),
}
const templateArgument = z.union([
  z.string(), z.number(), z.boolean(), z.null(),
  z.strictObject({ $var: z.enum(['thinking.enabled', 'thinking.effort', 'thinking.budget']), omitWhenOff: z.boolean().optional() }),
])
const completionsCompat = z.strictObject({
  ...commonCompat,
  supportsStore: z.boolean().optional(),
  supportsReasoningEffort: z.boolean().optional(),
  supportsUsageInStreaming: z.boolean().optional(),
  supportsFinishReason: z.boolean().optional(),
  maxTokensField: z.enum(['max_tokens', 'max_completion_tokens']).optional(),
  requiresToolResultName: z.boolean().optional(),
  requiresAssistantAfterToolResult: z.boolean().optional(),
  requiresNonNullAssistantContent: z.boolean().optional(),
  requiresToolsWithToolHistory: z.boolean().optional(),
  requiresThinkingAsText: z.boolean().optional(),
  requiresReasoningContentOnAssistantMessages: z.boolean().optional(),
  thinkingFormat: z.enum(['openai', 'deepseek', 'openrouter', 'together', 'baseten', 'zai', 'qwen',
    'chat-template', 'qwen-chat-template', 'string-thinking', 'ant-ling']).optional(),
  chatTemplateKwargs: z.record(z.string(), templateArgument).optional(),
  chatTemplateArgs: z.record(z.string(), templateArgument).optional(),
  supportsThinkingTokenBudget: z.boolean().optional(),
  thinkingTokenBudgetField: z.enum(['thinking_token_budget', 'thinking_budget', 'thinking_budget_tokens']).optional(),
  vllmPriority: z.number().optional(),
  cacheControlFormat: z.literal('anthropic').optional(),
})
const responsesCompat = z.strictObject({ ...commonCompat, supportsMaxOutputTokens: z.boolean().optional() })
const anthropicCompat = z.strictObject({
  supportsLongCacheRetention: z.boolean().optional(), supportsEagerToolInputStreaming: z.boolean().optional(),
  supportsCacheControlOnTools: z.boolean().optional(), supportsTemperature: z.boolean().optional(),
  forceAdaptiveThinking: z.boolean().optional(), allowEmptySignature: z.boolean().optional(),
  supportsStrictTools: z.boolean().optional(), supportsMessageThreads: z.boolean().optional(),
  supportsMidConvoSystemMessages: z.boolean().optional(), supportsMidConvoToolChanges: z.boolean().optional(),
})

/** Validate a Gateway model's supported protocol options before publishing it. */
function gatewayCompat(api: GatewayModel['api'], compat: GatewayModel['compat']) {
  if (compat === undefined) return undefined
  switch (api) {
    case 'openai-completions': return completionsCompat.parse(compat)
    case 'openai-responses': return responsesCompat.parse(compat)
    case 'anthropic-messages': return anthropicCompat.parse(compat)
  }
}

/** Gateway-owned deployment metadata; unknown fields are ignored, known fields are validated. */
const gatewayModelSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().min(1),
  aliases: z.array(z.string().trim().min(1)).default([]),
  context_window: z.number().int().positive(),
  max_output_tokens: z.number().int().positive(),
  input_modalities: z.array(z.enum(['text', 'image'])).min(1),
  output_modalities: z.array(z.literal('text')).min(1),
  capabilities: z.object({ tools: z.boolean(), streaming: z.boolean() }),
  reasoning_efforts: z.array(reasoningEffortSchema),
  default_reasoning_effort: reasoningEffortSchema.optional(),
  api: z.enum(['openai-completions', 'openai-responses', 'anthropic-messages']),
  compat: z.record(z.string(), z.unknown()).optional(),
  mock: z.boolean(),
}).refine(model => model.default_reasoning_effort === undefined || model.reasoning_efforts.includes(model.default_reasoning_effort), {
  path: ['default_reasoning_effort'],
  message: 'Default reasoning effort must be one of the model reasoning efforts.',
}).refine(model => model.reasoning_efforts.length === 0 || model.reasoning_efforts.some(effort => effort !== 'off'), {
  path: ['reasoning_efforts'],
  message: 'A reasoning model must offer an effort other than off.',
})
const gatewayCatalogSchema = z.object({ object: z.literal('list'), data: z.array(gatewayModelSchema) })
type GatewayModel = z.infer<typeof gatewayModelSchema>

/** One validated immutable catalog generation, shared by selectors and prepared calls. */
interface GatewayCatalog {
  readonly generation: number
  readonly models: readonly GatewayModel[]
  readonly byId: ReadonlyMap<string, GatewayModel>
  readonly profiles: ReadonlyMap<string, ReadonlyMap<string, ResolvedPiAiProviderProfile>>
}

type GatewayTraceId = Branded<'InsightGatewayTraceId'>

/** Fixed diagnostic fields which do not include provider response text or request contents. */
interface GatewayFailureDiagnostic {
  readonly source: 'account-token' | 'model-request' | 'model-stream'
  readonly status?: number
  readonly causeCode?: string
  readonly causeErrno?: string
  readonly causeSyscall?: string
}

/** Return a provider error field only when it is a bounded machine-readable identifier. */
function diagnosticCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : undefined
}

/** Return a syscall label only when it cannot contain a path, URL, or request data. */
function diagnosticSyscall(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(value) ? value : undefined
}

/** Read only safe, structured facts from a bounded Error cause chain. */
function diagnosticCause(error: unknown): Pick<GatewayFailureDiagnostic, 'causeCode' | 'causeErrno' | 'causeSyscall' | 'status'> {
  const seen = new Set<Error>()
  let current = error instanceof Error ? error : undefined
  let facts: Pick<GatewayFailureDiagnostic, 'causeCode' | 'causeErrno' | 'causeSyscall' | 'status'> = {}
  for (let depth = 0; current !== undefined && depth < 4 && !seen.has(current); depth += 1) {
    seen.add(current)
    const details = current as Error & {
      readonly code?: unknown
      readonly errno?: unknown
      readonly syscall?: unknown
      readonly status?: unknown
    }
    const code = diagnosticCode(details.code)
    const errno = diagnosticCode(details.errno)
    const syscall = diagnosticSyscall(details.syscall)
    facts = {
      ...facts,
      ...code === undefined ? {} : { causeCode: code },
      ...errno === undefined ? {} : { causeErrno: errno },
      ...syscall === undefined ? {} : { causeSyscall: syscall },
      ...facts.status === undefined && typeof details.status === 'number' && Number.isInteger(details.status) && details.status >= 100 && details.status <= 599
        ? { status: details.status }
        : {},
    }
    current = current.cause instanceof Error ? current.cause : undefined
  }
  return facts
}

/** Append only structured, bounded facts to the Session-visible LLM failure text. */
function diagnosticMessage(message: string, source: GatewayFailureDiagnostic['source'], error?: unknown, traceId?: GatewayTraceId): string {
  try {
    const { status, ...cause } = diagnosticCause(error)
    const fields = [
      `source=${source}`,
      ...traceId === undefined ? [] : [`traceId=${traceId}`],
      ...cause.causeCode === undefined ? [] : [`causeCode=${cause.causeCode}`],
      ...cause.causeErrno === undefined ? [] : [`errno=${cause.causeErrno}`],
      ...cause.causeSyscall === undefined ? [] : [`syscall=${cause.causeSyscall}`],
      ...status === undefined ? [] : [`status=${status}`],
    ]
    return `${message} [Insight Gateway ${fields.join(' ')}]`
  } catch (_error) {
    // Diagnostics must not replace the provider outcome.
    return traceId === undefined ? message : `${message} [Insight Gateway source=${source} traceId=${traceId}]`
  }
}

/**
 * An upstream iterator retained until its consumer or the adapter closes it.
 */
interface ActiveGatewayStream {
  /** Stop the upstream iterator and wait until its own cleanup settles. */
  close(): Promise<void>
}

/**
 * Fixed Gateway adapter whose operations belong to the desktop-integration lifecycle.
 *
 * Every request gets its own Pi adapter and credential resolver.  The wrapper also owns
 * active iterators because unregistering an LLM adapter only removes future routing; it
 * does not stop a prepared or already-dispatched stream that captured this adapter.
 */
export class InsightGatewayAdapter extends LlmAdapter {
  private readonly http: InsightHttpClient
  private readonly defaults = resolveAdapterOptions({})
  private catalog: GatewayCatalog | undefined
  private refreshGeneration = 0
  private refreshTimer?: ReturnType<typeof setInterval>
  private refresh: { afterDenial: boolean; promise: Promise<GatewayCatalog> } | undefined
  private readonly denied = new Set<string>()
  private readonly options: Omit<PiAiAdapterOptions, 'profiles' | 'resolveApiKey'>
  private readonly accountFailures = new WeakSet<Error>()
  private readonly lifetime = new AbortController()
  private readonly activeStreams = new Set<ActiveGatewayStream>()
  private readonly operations = new Set<Promise<void>>()
  private closed = false
  private closing: Promise<void> | undefined

  constructor(
    private readonly ctx: Context,
    private readonly environment: AuthEnvironment,
    account: { getAccessToken(signal?: AbortSignal): Promise<string> },
    private readonly imageOffloadCountQuantum: number,
  ) {
    super()
    this.http = new InsightHttpClient({
      baseUrl: desktopServiceEnvironment(environment).modelBaseUrl,
      getAccessToken: signal => account.getAccessToken(signal),
      prepareHeaders(headers, token) {
        headers.delete('token')
        headers.set('authorization', `Bearer ${token}`)
      },
    })
    this.options = {
      auth: { credentials: new InMemoryCredentialStore(), authContext: {
        env: () => Promise.resolve(undefined), fileExists: () => Promise.resolve(false),
      } },
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
        attachments,
        hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath),
        ref,
      ),
    }
  }

  /**
   * Read a default from the last published directory without starting network work.
   * @param preferred - saved model or alias to retain while available; omission selects the first model.
   * @returns the preferred ID when it supports tools and streaming, otherwise the first such model's canonical ID.
   * @throws LlmError when no directory has loaded or no model supports tools and streaming.
   */
  defaultModelId(preferred?: string): string {
    this.assertOpen()
    const catalog = this.catalog
    if (catalog === undefined) throw new LlmError('请先加载模型列表后重试', 'UNKNOWN_MODEL')
    if (preferred !== undefined) {
      const saved = catalog.byId.get(preferred)
      if (saved?.capabilities.tools && saved.capabilities.streaming) return preferred
    }
    const first = catalog.models.find(model => model.capabilities.tools && model.capabilities.streaming)
    if (first === undefined) throw new LlmError('模型网关没有支持工具和流式响应的模型，请联系管理员后重试', 'UNKNOWN_MODEL')
    return first.id
  }

  /**
   * Check a saved reasoning preference against the last published directory.
   * @param model - model ID or alias in the current directory.
   * @param effort - saved reasoning level to retain only while advertised.
   * @returns whether the model currently offers that effort.
   */
  supportsReasoningEffort(model: string, effort: ReasoningEffortId): boolean {
    return this.catalog?.byId.get(model)?.reasoning_efforts.some(level => level === effort) ?? false
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: provider }
  }

  override providerRetryPolicy(provider: string): ResolvedRetryPolicy | undefined {
    this.assertProvider(provider)
    return this.defaults.retryPolicy
  }

  override imageRequestTarget(provider: string, model: string, image: ImageAttachmentRef): ImageRequestTarget {
    const catalog = this.catalog
    if (catalog === undefined) throw new LlmError('请先加载模型列表后重试图片输入', 'UNKNOWN_MODEL')
    const entry = this.modelOf(catalog, provider, model)
    return this.delegate(this.lifetime.signal, undefined, catalog.profiles.get(entry.id)).imageRequestTarget(provider, entry.id, image)
  }

  override async listModels(provider: string, signal?: AbortSignal): Promise<readonly LlmModelInfo[]> {
    this.assertOpen()
    this.assertProvider(provider)
    const requestSignal = this.requestSignal(signal)
    // A live Host owns refreshes. Selector reads after an update reuse the published generation.
    const catalog = await this.track(this.refreshTimer === undefined
      ? this.loadCatalog(requestSignal) : this.catalogFor(requestSignal))
    return catalog.models.map(model => ({
      provider, id: model.id, name: model.name + (model.mock ? ' [Mock]' : ''), inputModalities: model.input_modalities,
    }))
  }

  /**
   * Refresh the signed-in account's directory independently of the number of open sessions.
   * @param intervalMs - Validated interval for the active desktop profile.
   */
  startCatalogRefresh(intervalMs: number): void {
    this.assertOpen()
    if (this.refreshTimer !== undefined) return
    this.refreshTimer = setInterval(() => { this.refreshInBackground(false) }, intervalMs)
    this.refreshTimer.unref()
  }

  /**
   * Check a model during Host resolution without treating a missing route as a denial.
   * @param model - Session model ID or alias.
   * @param signal - Cancellation of the resolution request.
   * @returns The known access state, or unknown if the Gateway could not confirm it.
   */
  async selectionAccess(model: string, signal: AbortSignal): Promise<'allowed' | 'denied' | 'unknown'> {
    this.assertOpen()
    signal.throwIfAborted()
    if (this.catalog?.byId.has(model)) return 'allowed'
    if (this.denied.has(model)) return 'denied'
    try {
      await this.track(this.verifyAccess(model, this.requestSignal(signal)))
      return 'allowed'
    } catch (error) {
      signal.throwIfAborted()
      return error instanceof LlmError && error.code === accessDenied.code ? 'denied' : 'unknown'
    }
  }

  /** Only a missing exact route needs a separate check. */
  private async verifyAccess(model: string, signal: AbortSignal): Promise<void> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.defaults.streamIdleTimeoutMs)])
    try {
      const response = await this.http.request('/models/check-access', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model }), signal: deadline,
      })
      const status = response.status
      if (status === 403 && response.headers.get('x-insight-model-access') === 'denied') {
        this.onAccessDenied(model)
        throw LlmError.fromFailure(accessDenied)
      }
      if (status === 401) throw new LlmError('登录已失效，请重新登录后继续会话', 'AUTH', { status })
      if (status === 403) throw new LlmError('模型服务拒绝访问，请检查登录状态或联系管理员', 'AUTH', { status })
      if (!response.ok) throw new LlmError('暂时无法验证模型权限，请稍后重试', 'TRANSPORT', { status })
      const result = accessResponse.safeParse(await response.json())
      deadline.throwIfAborted()
      if (!result.success) throw new LlmError('模型权限响应格式无效，请联系管理员', 'MALFORMED_RESPONSE')
      if (this.catalog?.byId.get(model)?.id !== result.data.model) {
        const refreshed = await this.refreshCatalog(false)
        deadline.throwIfAborted()
        if (this.modelOf(refreshed, INSIGHT_MODEL_PROVIDER, model).id !== result.data.model) {
          throw new LlmError('模型目录已变更，请刷新模型列表并重新选择', 'UNKNOWN_MODEL')
        }
      }
    } catch (error) {
      if (signal.aborted) throw new LlmError('模型权限检查已取消', 'ABORTED')
      if (deadline.aborted) throw new LlmError('模型权限检查超时，请稍后重试', 'TIMEOUT')
      if (error instanceof InsightRequestNotSentError) this.credentialFailure(error.cause, deadline)
      if (error instanceof LlmError) throw error
      if (error instanceof SyntaxError) throw new LlmError('模型权限响应格式无效，请联系管理员', 'MALFORMED_RESPONSE')
      throw new LlmError('无法验证模型权限，请检查网络后重试', 'TRANSPORT')
    }
  }

  /** Immediately withdraw the denied route even when the following directory request fails. */
  private onAccessDenied(model: string): void {
    if (this.closed) return
    const current = this.catalog
    const entry = current?.byId.get(model)
    const firstDenial = !this.denied.has(model)
    if (!firstDenial && !entry && this.refresh?.afterDenial) return
    // Even an unlisted model may appear in a poll that started before this refusal.
    const generation = ++this.refreshGeneration
    if (current && entry) {
      const byId = new Map(current.byId)
      for (const id of [entry.id, ...entry.aliases]) {
        this.denied.add(id)
        byId.delete(id)
      }
      const profiles = new Map(current.profiles)
      profiles.delete(entry.id)
      this.catalog = { generation, models: current.models.filter(m => m !== entry), byId, profiles }
    } else {
      this.denied.add(model)
      if (current) this.catalog = { ...current, generation }
    }
    if (firstDenial || entry) this.notifyAccessChange()
    this.refreshInBackground(true)
  }

  /** An older poll cannot satisfy a new denial. Concurrent denial refreshes share a request. */
  private refreshCatalog(afterDenial: boolean): Promise<GatewayCatalog> {
    if (this.refresh && (!afterDenial || this.refresh.afterDenial)) return this.refresh.promise
    const before = this.catalog
    const promise = this.track(this.loadCatalog(this.lifetime.signal)).then((catalog) => {
      if (this.refresh?.promise === promise && !isDeepStrictEqual(before?.models, catalog.models)) {
        this.notifyAccessChange()
      }
      return catalog
    }).finally(() => {
      if (this.refresh?.promise === promise) this.refresh = undefined
    })
    this.refresh = { afterDenial, promise }
    return promise
  }

  private refreshInBackground(afterDenial: boolean): void {
    if (this.closed) return
    void this.refreshCatalog(afterDenial).catch(() => {
      if (!this.closed) this.ctx.logger.warn('Insight Gateway: model catalog refresh failed')
    })
  }

  private notifyAccessChange(): void {
    if (this.closed) return
    try { this.ctx.emit('llm/models-updated', INSIGHT_MODEL_PROVIDER) }
    catch (_error) { this.ctx.logger.warn('Insight Gateway: model catalog invalidation listener failed') }
  }

  override async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    this.assertOpen()
    const requestSignal = this.requestSignal(signal)
    return await this.track((async () => {
      let catalog = await this.catalogFor(requestSignal)
      // Explicit subagent choices are resolved before there is a queue or a prepared stream.
      if (provider === INSIGHT_MODEL_PROVIDER && !catalog.byId.has(model)) {
        const access = await this.selectionAccess(model, requestSignal)
        if (access === 'denied') throw LlmError.fromFailure(accessDenied)
        if (access === 'allowed') catalog = await this.catalogFor(requestSignal)
      }
      const entry = this.modelOf(catalog, provider, model)
      const delegate = this.delegate(requestSignal, undefined, catalog.profiles.get(entry.id))
      const resolved = await delegate.resolveModel(provider, entry.id, requestSignal)
      return { ...resolved, id: model }
    })())
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    this.assertOpen()
    const requestSignal = this.requestSignal(signal)
    return await this.track(this.prepare(provider, model, requestSignal))
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.streamWithLifetime(options)
  }

  /** Stop new requests and cancel admitted work before Cordis waits for dependent initialization. */
  beginShutdown(): void {
    this.closed = true
    clearInterval(this.refreshTimer)
    this.lifetime.abort()
  }

  /**
   * Stop admission, cancel every Gateway-owned request and await stream iterator cleanup.
   *
   * @returns when credential resolution and every upstream iterator this adapter started have settled.
   */
  async dispose(): Promise<void> {
    if (this.closing !== undefined) {
      await this.closing
      return
    }
    this.beginShutdown()
    this.closing = this.close()
    await this.closing
  }

  /** Prepare a call while retaining the product profile but binding dispatch to its own signal. */
  private async prepare(provider: string, model: string, signal: AbortSignal): Promise<PreparedAdapterCall> {
    let catalog = await this.catalogFor(signal)
    if (!catalog.byId.has(model) && provider === INSIGHT_MODEL_PROVIDER) {
      try {
        await this.verifyAccess(model, signal)
      } catch (error) {
        if (!(error instanceof LlmError) || error.code !== accessDenied.code) throw error
        // The loop writes admitted input after preparation. Settle the refusal on its stream,
        // including historical selections with an explicit effort, without dispatching any model.
        return {
          model: { provider, id: model, name: model, reasoning: {
            efforts: reasoningEffortSchema.options.map(name => ({ id: ReasoningEffortId(name), name })),
          } },
          stream: () => Readable.from([deniedFinish]),
        }
      }
      catalog = await this.catalogFor(signal)
    }
    const entry = this.modelOf(catalog, provider, model)
    const prepared = await this.delegate(signal, undefined, catalog.profiles.get(entry.id)).prepareCall(provider, entry.id, signal)
    this.assertOpen()
    return {
      ...prepared,
      model: { ...prepared.model, id: model },
      stream: options => this.streamWithLifetime(options, catalog),
    }
  }

  /** Wrap the upstream iterator so teardown can close it even when its consumer is paused at a yield. */
  private async * streamWithLifetime(options: GenerateOptions, preparedCatalog?: GatewayCatalog): AsyncIterable<StreamChunk> {
    this.assertOpen()
    const signal = this.requestSignal(options.signal)
    const traceId = brandString<GatewayTraceId>(randomUUID())
    let upstream: AsyncIterator<StreamChunk>
    let response: ReturnType<typeof trackGatewayResponse>
    try {
      const catalog = preparedCatalog ?? await this.track(this.catalogFor(signal))
      this.assertOpen()
      signal.throwIfAborted()
      const entry = this.modelOf(catalog, options.provider, options.model)
      const request = gatewayRequestOptions(options, entry)
      response = trackGatewayResponse(catalog.profiles.get(entry.id))
      upstream = this.delegate(signal, traceId, response.profiles).stream({ ...request, signal })[Symbol.asyncIterator]()
    } catch (error) {
      if (error instanceof Error && this.accountFailures.has(error)) throw error
      throw this.modelFailure('model-request', error, signal, traceId)
    }
    let close: Promise<void> | undefined
    const active: ActiveGatewayStream = {
      close: () => {
        close ??= Promise.resolve(upstream.return?.()).then(() => undefined)
        return close
      },
    }
    this.activeStreams.add(active)
    try {
      while (true) {
        let next: IteratorResult<StreamChunk>
        try {
          next = await upstream.next()
        } catch (error) {
          if (!(error instanceof Error && this.accountFailures.has(error))) {
            throw this.modelFailure('model-stream', error, signal, traceId)
          }
          throw error
        }
        if (next.done) return
        const chunk = next.value
        if (!signal.aborted && chunk.type === 'finish' && chunk.reason.kind === 'error'
          && chunk.reason.failure.status === 403 && response.denied()) {
          this.onAccessDenied(options.model)
          yield deniedFinish
          return
        }
        yield this.withFinishDiagnostic(next.value, signal, traceId)
      }
    } finally {
      try {
        await active.close()
      } finally {
        this.activeStreams.delete(active)
      }
    }
  }

  /** Combine a caller cancellation with the adapter lifetime without sharing mutable request state. */
  private requestSignal(signal?: AbortSignal): AbortSignal {
    return signal === undefined ? this.lifetime.signal : AbortSignal.any([signal, this.lifetime.signal])
  }

  /** Refuse calls captured after plugin unload begins. */
  private assertOpen(): void {
    if (this.closed) throw new LlmError('模型服务正在停止', 'ABORTED')
  }

  /** Retain a pending non-stream operation until plugin teardown can observe its settlement. */
  private track<T>(operation: Promise<T>): Promise<T> {
    const settled = operation.then(() => undefined, () => undefined)
    this.operations.add(settled)
    void settled.finally(() => { this.operations.delete(settled) })
    return operation
  }

  /** Close the resources captured before new work admission was stopped. */
  private async close(): Promise<void> {
    const streams = [...this.activeStreams].map(stream => stream.close())
    const settled = await Promise.allSettled([...streams, ...this.operations])
    const failures: unknown[] = []
    for (const result of settled) {
      if (result.status === 'rejected') failures.push(result.reason)
    }
    if (failures.length > 0) throw new AggregateError(failures, 'Insight Gateway stream cleanup failed.')
  }

  /** Construct an adapter with one request's cancellation and no retained token state. */
  private delegate(
    signal: AbortSignal,
    traceId: GatewayTraceId | undefined,
    profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile> | undefined,
  ): PiAiAdapter {
    return new PiAiAdapter({
      ...this.options,
      profiles: () => {
        if (profiles === undefined) throw new LlmError('模型目录缺少请求配置，请刷新后重试', 'UNKNOWN_MODEL')
        return profiles
      },
      ...traceId === undefined ? {} : { prepareHeaders: (_request, headers) => {
        headers.set('traceid', traceId)
        return headers
      } } satisfies Pick<PiAiAdapterOptions, 'prepareHeaders'>,
      resolveApiKey: () => this.accessToken(signal),
    })
  }

  /** Resolve credentials without retaining them in a catalog or prepared call. */
  private async accessToken(signal: AbortSignal): Promise<string | undefined> {
    try { return await this.http.accessToken(signal) }
    catch (error) { return this.credentialFailure(error, signal) }
  }

  /** Reuse the last complete generation while the account refreshes. */
  private catalogFor(signal: AbortSignal): Promise<GatewayCatalog> {
    signal.throwIfAborted()
    return this.catalog === undefined ? this.loadCatalog(signal) : Promise.resolve(this.catalog)
  }

  private assertProvider(provider: string): void {
    if (provider !== INSIGHT_MODEL_PROVIDER) throw new LlmError('未知模型服务', 'UNKNOWN_MODEL')
  }

  private modelOf(catalog: GatewayCatalog, provider: string, id: string): GatewayModel {
    this.assertProvider(provider)
    const model = catalog.byId.get(id)
    if (model === undefined) throw new LlmError('模型已不可用，请刷新模型列表并重新选择', 'UNKNOWN_MODEL')
    return model
  }

  /** Publish only a complete validated catalog; failed refreshes reject without replacing it. */
  private async loadCatalog(signal: AbortSignal): Promise<GatewayCatalog> {
    const generation = ++this.refreshGeneration
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.defaults.streamIdleTimeoutMs)])
    try {
      let response: Response
      try {
        response = await this.http.request('/models', { signal: deadline })
      } catch (error) {
        if (error instanceof InsightRequestNotSentError) this.credentialFailure(error.cause, deadline)
        throw new LlmError('无法连接模型服务，请检查网络后重试', deadline.aborted ? 'TIMEOUT' : 'TRANSPORT')
      }
      if (!response.ok) throw new LlmError('无法获取模型列表，请检查登录状态和网络后重试', 'TRANSPORT', { status: response.status })
      const parsed = gatewayCatalogSchema.safeParse(await response.json())
      if (!parsed.success) throw new LlmError('模型列表格式无效，请联系服务管理员后重试', 'MALFORMED_RESPONSE')
      const byId = new Map<string, GatewayModel>()
      const profiles = new Map<string, ReadonlyMap<string, ResolvedPiAiProviderProfile>>()
      for (const model of parsed.data.data) {
        for (const id of [model.id, ...model.aliases]) {
          if (byId.has(id)) throw new LlmError('模型列表包含重复标识，请联系服务管理员', 'MALFORMED_RESPONSE')
          byId.set(id, model)
        }
        profiles.set(model.id, gatewayProfiles(this.environment, [model], this.imageOffloadCountQuantum))
      }
      deadline.throwIfAborted()
      this.assertOpen()
      const catalog = { generation, models: parsed.data.data, byId, profiles }
      if (this.catalog === undefined || this.catalog.generation < generation) {
        this.catalog = catalog
        for (const id of byId.keys()) this.denied.delete(id)
      }
      return this.catalog
    } catch (error) {
      if (signal.aborted) throw new LlmError('模型列表请求已取消', 'ABORTED')
      if (error instanceof LlmError) throw error
      throw new LlmError('无法加载模型列表，请检查网络或联系服务管理员后重试', deadline.aborted ? 'TIMEOUT' : 'MALFORMED_RESPONSE')
    }
  }

  /** Identify account-token failures without copying private IPC details into the Session. */
  private credentialFailure(error: unknown, signal: AbortSignal): never {
    if (signal.aborted) throw new LlmError('模型请求已取消', 'ABORTED', { cause: error instanceof Error ? error : undefined })
    if (error instanceof InsightAccountAccessError) {
      if (error.reason === 'cancelled') throw new LlmError('模型请求已取消', 'ABORTED', { cause: error })
      const failure = error.reason === 'expired' || error.reason === 'disposed'
        ? new LlmError(diagnosticMessage('登录已失效，请重新登录后继续会话', 'account-token', error), 'AUTH', { cause: error })
        : new LlmError(diagnosticMessage('暂时无法验证登录，请检查网络后重试', 'account-token', error), 'TRANSPORT', { cause: error })
      this.accountFailures.add(failure)
      throw failure
    }
    const failure = new LlmError(diagnosticMessage('暂时无法验证登录，请检查网络后重试', 'account-token', error), 'TRANSPORT', {
      cause: error instanceof Error ? error : undefined,
    })
    this.accountFailures.add(failure)
    throw failure
  }

  /** Preserve an adapter failure's routing fields while adding Session-visible diagnostics. */
  private modelFailure(source: 'model-request' | 'model-stream', error: unknown, signal: AbortSignal, traceId: GatewayTraceId): unknown {
    if (signal.aborted || error instanceof LlmError && error.code === 'ABORTED') return error
    try {
      if (error instanceof LlmError) {
        return LlmError.fromFailure({
          ...error.failure,
          message: diagnosticMessage(error.message, source, error, traceId),
        }, { cause: error })
      }
      const code = error instanceof HarnessError ? error.code : 'UNKNOWN'
      return LlmError.fromFailure({
        message: diagnosticMessage(error instanceof Error ? error.message : '模型请求失败', source, error, traceId), code,
      }, { cause: error instanceof Error ? error : undefined })
    } catch (_diagnosticError) {
      return error
    }
  }

  /** Add a diagnostic to PiAi's in-band terminal error without changing its retry fields. */
  private withFinishDiagnostic(chunk: StreamChunk, signal: AbortSignal, traceId: GatewayTraceId): StreamChunk {
    if (signal.aborted || chunk.type !== 'finish' || chunk.reason.kind !== 'error') return chunk
    try {
      const { failure } = chunk.reason
      if (failure.code === accessDenied.code) return chunk
      const message = failure.code === 'TRANSPORT' || failure.code === 'TIMEOUT'
        ? '模型网络请求失败，请检查网络后重试'
        : failure.message
      return { ...chunk, reason: { kind: 'error', failure: {
        ...failure, message: diagnosticMessage(message, 'model-stream', undefined, traceId),
      } } }
    } catch (_diagnosticError) {
      return chunk
    }
  }
}

/** Check streaming and tool support and cap output tokens for the selected model. */
function gatewayRequestOptions(options: GenerateOptions, model: GatewayModel): GenerateOptions {
  if (!model.capabilities.streaming) throw new LlmError('此模型不支持流式响应，请选择其他模型', 'UNSUPPORTED_OPTION')
  if (!model.capabilities.tools && options.tools?.length) throw new LlmError('此模型不支持工具调用，请选择其他模型', 'UNSUPPORTED_OPTION')
  return { ...options, model: model.id, maxTokens: Math.min(options.maxTokens ?? model.max_output_tokens, model.max_output_tokens) }
}

/** Add the Gateway sampling flag without converting the Canvas parameter schema. */
function strictCanvasToolPayload(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null || !('tools' in payload) || !Array.isArray(payload.tools)) return payload
  const tools = payload.tools.map((tool: unknown) => {
    if (typeof tool !== 'object' || tool === null || !('type' in tool) || tool.type !== 'function' || !('function' in tool)) return tool
    const definition = tool.function
    if (typeof definition !== 'object' || definition === null || !('name' in definition) || definition.name !== 'canvas_node_edit') return tool
    return { ...tool, function: { ...definition, strict: true } }
  })
  return { ...payload, tools }
}

/** Validate each server-declared protocol and compatibility profile before publishing the catalog. */
function gatewayProfiles(
  environment: AuthEnvironment, models: GatewayModel[], imageOffloadCountQuantum: number,
): ReadonlyMap<string, ResolvedPiAiProviderProfile> {
  const official = resolveAdapterOptions({})
  const config = PiAiConfig({ providers: {
    [INSIGHT_MODEL_PROVIDER]: {
      api: models[0]?.api ?? 'openai-completions',
      ...models[0]?.default_reasoning_effort === undefined ? {} : { reasoning: models[0].default_reasoning_effort },
      baseURL: desktopServiceEnvironment(environment).modelBaseUrl,
      models: models.map(model => ({
        id: model.id,
        name: model.name + (model.mock ? ' [Mock]' : ''),
        contextWindow: model.context_window,
        maxTokens: model.max_output_tokens,
        input: model.input_modalities,
        ...model.compat === undefined ? {} : { compat: model.compat },
        reasoningEfforts: model.reasoning_efforts.length === 0 ? false : Object.fromEntries(
          model.reasoning_efforts.map(effort => [effort, effort === 'off' ? null : effort]),
        ),
      })),
      streamIdleTimeoutMs: official.streamIdleTimeoutMs,
      maxRequestImageBytes: official.maxInlineRequestImageBytes,
      requestImageMaxBytes: official.maxInlineRequestImageBytes,
      retryPolicy: {
        mode: official.retryPolicy.mode,
        ...official.retryPolicy.mode === 'normal'
          ? { maxRetries: official.retryPolicy.maxRetries, retryableCodes: [...official.retryPolicy.retryableCodes] }
          : {},
        backoff: {
          initialDelayMs: official.retryPolicy.initialDelayMs,
          maxDelayMs: official.retryPolicy.maxDelayMs,
          jitterRatio: official.retryPolicy.jitterRatio,
        },
      },
    },
  } })
  const source = config.providers.get()[INSIGHT_MODEL_PROVIDER]
  if (source === undefined) throw new Error('Insight Gateway requires a configured model provider.')
  const settings = z.object({
    streamIdleTimeoutMs: z.number().positive(),
    maxRequestImageBytes: z.number().int().positive(),
    maxRequestImages: z.number().int().positive(),
    requestImageBudgetCount: z.number().int().positive(),
    requestImagePixelBudget: z.number().int().positive(),
  }).parse(source)
  if (imageOffloadCountQuantum > settings.maxRequestImages) {
    throw new Error('Insight Gateway imageOffloadCountQuantum exceeds the request image limit.')
  }
  const model = models[0]
  if (model === undefined) throw new Error('Insight Gateway requires a model.')
  const factories: Record<GatewayModel['api'], () => ProviderStreams> = {
    'openai-completions': openAICompletionsApi,
    'openai-responses': openAIResponsesApi,
    'anthropic-messages': anthropicMessagesApi,
  }
  const api = factories[model.api]()
  const compat = gatewayCompat(model.api, model.compat)
  const thinkingLevelMap: ThinkingLevelMap = {}
  for (const level of reasoningEffortSchema.options) {
    if (!model.reasoning_efforts.includes(level)) thinkingLevelMap[level] = null
    else if (level !== 'off') thinkingLevelMap[level] = level
  }
  const piModel: Model<Api> = {
    id: model.id, name: model.name + (model.mock ? ' [Mock]' : ''), api: model.api,
    provider: INSIGHT_MODEL_PROVIDER, baseUrl: desktopServiceEnvironment(environment).modelBaseUrl,
    input: model.input_modalities, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: model.context_window, maxTokens: model.max_output_tokens,
    reasoning: model.reasoning_efforts.length > 0,
    ...model.reasoning_efforts.length === 0 ? {} : { thinkingLevelMap },
    ...compat === undefined ? {} : { compat },
  }
  const provider: Provider = {
    id: INSIGHT_MODEL_PROVIDER, name: INSIGHT_MODEL_PROVIDER, baseUrl: piModel.baseUrl,
    auth: { apiKey: { name: INSIGHT_MODEL_PROVIDER, resolve: ({ credential }) => Promise.resolve({
      auth: credential?.key === undefined ? {} : { apiKey: credential.key }, source: INSIGHT_MODEL_PROVIDER,
    }) } },
    getModels: () => [piModel],
    stream: (requested, context, options) => api.stream(requested, context, options),
    streamSimple: (requested, context, options) => api.streamSimple(requested, context, options),
  }
  const profile: ResolvedPiAiProviderProfile = {
    ...settings,
    provider: INSIGHT_MODEL_PROVIDER,
    displayName: INSIGHT_MODEL_PROVIDER,
    headers: InsightHttpClient.commonHeaders,
    imageOffloadCountQuantum,
    maxImageBytes: official.maxInlineRequestImageBytes,
    retryPolicy: official.retryPolicy,
    ...model.default_reasoning_effort === undefined ? {} : { reasoning: model.default_reasoning_effort },
    piProvider: provider,
    modelErrors: new Map(), configuredMaxTokens: new Map([[model.id, model.max_output_tokens]]),
  }
  return new Map([[INSIGHT_MODEL_PROVIDER, {
    ...profile,
    piProvider: {
      ...provider,
      streamSimple(model, context, options) {
        return provider.streamSimple(model, context, {
          ...options,
          onPayload: async (payload, requestModel) => {
            const prepared = await options?.onPayload?.(payload, requestModel)
            return strictCanvasToolPayload(prepared === undefined ? payload : prepared)
          },
        })
      },
    },
  }]])
}

/**
 * Create the fixed Insight Gateway adapter for one Desktop Host process.
 * @param ctx - Host context containing the trusted Main-account service.
 * @param environment - Product-selected paired service environment.
 * @param imageOffloadCountQuantum - Number of images offloaded after a request count overflow.
 * @returns adapter that never stores or exposes the account token.
 */
export function createInsightModelGatewayAdapter(
  ctx: Context, environment: AuthEnvironment, imageOffloadCountQuantum: number,
): InsightGatewayAdapter {
  return new InsightGatewayAdapter(ctx, environment, ctx.insightAccount, imageOffloadCountQuantum)
}
