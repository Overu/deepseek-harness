/** Insight Desktop Host services and live task notifications. */
import { FiberState, type Context, type Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import Schema from '@deepseek-ai/schemastery'
import { InsightAccount } from '../host.ts'
import { installInsightDefaultModel, type SavedModelSelection } from '../default-model.ts'
import type { AuthEnvironment } from '../shared/auth-contracts.ts'
import { toolArgumentFailure } from '../shared/tool-argument-failure.ts'
import { installNotificationTransport } from './notifications.ts'
import { INSIGHT_MODEL_ACCESS, INSIGHT_MODELS_CHANNEL } from '../shared/model-access.ts'
import { installTaskNotifications } from './task-notifications.ts'
import { startInsightBusinessServices } from './business-services.ts'
import { createInsightModelGatewayAdapter, INSIGHT_MODEL_PROVIDER, type InsightGatewayAdapter } from './model-gateway.ts'

/** Stable Cordis plugin identity used by the Insight desktop profile. */
export const name = 'insight-desktop-integration'

/** This provider needs the Host LLM registry for its fixed Gateway route. */
export const inject: readonly string[] = ['llm', 'web', 'shellEnv']

/** Optional Web Host transport for the native model picker's account hint. */
interface ModelConnection {
  rpc: {
    handle(channel: string, handler: (
      method: string, payload: unknown, signal: AbortSignal, peer: { principal: { kind: string } },
    ) => Promise<{ ok: true; value: string } | { ok: false; error: { code: string; message: string; details: object } }>): () => Promise<void>
  }
}

/** Required deadline for private Main-to-Host credential requests. */
export interface Config {
  /** Enable the Gateway-owned default model selection. */
  readonly gatewayDefaultModel?: boolean
  /** Saved selection in the Insight profile. */
  readonly modelSelection: Volatile<SavedModelSelection>
  /** Maximum wait for Desktop Main to return an access token. */
  readonly requestTimeoutMs: number
  /** Whole seconds between model catalog refreshes for the signed-in account. */
  readonly modelCatalogRefreshSeconds: number
  /** Number of oldest images offloaded on overflow. Saved profiles without this field use 10. */
  readonly imageOffloadCountQuantum: number
  /** Fixed paired account and model service environment selected by the product build. */
  readonly serviceEnvironment: AuthEnvironment
  /** Maximum concurrent skill operations; overflow is rejected before upstream dispatch. */
  readonly skillProxyMaxActiveRequests: number
  /** Maximum bytes retained across accepted local skill request bodies. */
  readonly skillProxyMaxBufferedRequestBytes: number
  /** Complete skill request deadline, including long-running media streams. */
  readonly skillProxyRequestTimeoutMs: number
}

/** Reject invalid deployment deadlines while loading the desktop profile. */
export const Config = Schema.object({
  gatewayDefaultModel: Schema.boolean(),
  modelSelection: Schema.object({
    provider: Schema.string(), model: Schema.string(), reasoningEffort: Schema.string(),
  }).volatile(),
  requestTimeoutMs: Schema.number().min(1).max(2_147_483_647).required(),
  // Keep the converted delay within Node's signed 32-bit millisecond timer limit.
  modelCatalogRefreshSeconds: Schema.number().min(1).max(2_147_483).step(1).default(300),
  imageOffloadCountQuantum: Schema.number().min(1).max(50).step(1).default(10),
  serviceEnvironment: Schema.union(['test', 'production'] as const).required(),
  skillProxyMaxActiveRequests: Schema.number().min(1).max(64).step(1).required(),
  skillProxyMaxBufferedRequestBytes: Schema.number().min(1).max(128 * 1024 * 1024).step(1).required(),
  skillProxyRequestTimeoutMs: Schema.number().min(1).max(2_147_483_647).step(1).required(),
})

/**
 * Register the Host-only account service, managed model with pre-dispatch recovery, and authenticated Web services.
 * @param ctx - Host context that owns the composed integration lifecycle.
 * @param config - Validated product deployment settings.
 * @returns when all child providers are active, or rejects after rolling back their resources.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  installNotificationTransport(ctx)
  let taskFiber!: ReturnType<Context['plugin']>
  let accountFiber!: ReturnType<Context['plugin']>
  let gatewayFiber!: ReturnType<Context['inject']>
  let businessFiber!: ReturnType<Context['inject']>
  let gateway: InsightGatewayAdapter | undefined
  ctx.on('internal/plugin', (fiber) => {
    if (fiber === ctx.fiber && fiber.uid === null) gateway?.beginShutdown()
  })
  ctx.on('internal/status', (fiber) => {
    if (fiber === ctx.fiber && fiber.state === FiberState.UNLOADING) gateway?.beginShutdown()
  })
  const dispose = ctx.effect(function* () {
    taskFiber = ctx.plugin(installTaskNotifications)
    yield taskFiber.dispose

    accountFiber = ctx.plugin((accountCtx) => {
      new InsightAccount(accountCtx, { requestTimeoutMs: config.requestTimeoutMs })
    })
    yield accountFiber.dispose

    gatewayFiber = ctx.inject(['insightAccount', 'llm'], async (gatewayCtx) => {
      const adapter = createInsightModelGatewayAdapter(gatewayCtx, config.serviceEnvironment, config.imageOffloadCountQuantum)
      gateway = adapter
      const unregister = gatewayCtx.llm.registerAdapter([INSIGHT_MODEL_PROVIDER], adapter)
      gatewayCtx.effect(() => async () => {
        unregister()
        await adapter.dispose()
      }, 'insight-desktop: model gateway')
      gatewayCtx.on('internal/status', (fiber) => {
        if (fiber === gatewayCtx.fiber && fiber.state === FiberState.UNLOADING) adapter.beginShutdown()
      })
      gatewayCtx.on('internal/plugin', (fiber) => {
        if (fiber === gatewayCtx.fiber && fiber.uid === null) adapter.beginShutdown()
      })
      if (config.gatewayDefaultModel) await installInsightDefaultModel(gatewayCtx, ctx, adapter, config.modelSelection)
      if (ctx.fiber.uid === null) throw new Error('Insight integration stopped during model discovery')
      adapter.startCatalogRefresh(config.modelCatalogRefreshSeconds * 1_000)
      gatewayCtx.inject(['connection', 'webServer'], (scope) => {
        const connection = scope.get('connection') as ModelConnection
        connection.rpc.handle(INSIGHT_MODELS_CHANNEL, async (method, model, signal, peer) => {
          if (peer.principal.kind !== 'owner' || method !== INSIGHT_MODEL_ACCESS
            || typeof model !== 'string' || !model.trim() || model.length > 512) {
            return { ok: false, error: { code: 'insight-models/forbidden', message: 'Invalid model access request.', details: {} } }
          }
          return { ok: true, value: await adapter.selectionAccess(model, signal) }
        })
      })
      gatewayCtx.inject(['systemPrompt'], function toolArgumentRecovery(retryCtx) {
        const retrying = new WeakMap<Session, string>()
        const diagnostics = new WeakMap<Session, ReturnType<typeof toolArgumentFailure>>()
        retryCtx.systemPrompt.context({
          name: 'insight-tool-argument-retry',
          order: 0,
          required: true,
          text: ({ agent }) => agent === undefined ? '' : retrying.get(agent.session) ?? '',
        })
        retryCtx.on('agent/request-error', ({ agent, provider, failure, signal }, next) => {
          // On this route pi-ai uses this code for invalid completed tool arguments.
          if (provider !== INSIGHT_MODEL_PROVIDER || failure.code !== 'INVALID_TOOL_ARGUMENTS') return next()
          if (signal.aborted || retrying.has(agent.session)) return Promise.resolve(undefined)
          const diagnostic = diagnostics.get(agent.session)
          const detail = diagnostic === undefined ? '' : ` Tool call "${diagnostic.name}": ${diagnostic.detail}.`
          retrying.set(agent.session, `The previous tool call arguments could not be parsed as JSON.${detail} No tools ran in that attempt. Regenerate valid JSON according to the tool schema.`)
          return Promise.resolve({ kind: 'retry' })
        }, { global: true, prepend: true })
        retryCtx.on('session/event', (session, event) => {
          if (event.type === 'assistant/attempt') diagnostics.set(session, toolArgumentFailure(event.data.stream))
          if (event.type === 'step/end') {
            diagnostics.delete(session)
            retrying.delete(session)
          }
        }, { global: true })
      })
    })
    yield gatewayFiber.dispose

    businessFiber = ctx.inject(['insightAccount', 'web', 'shellEnv'], async (businessCtx) => {
      const services = await startInsightBusinessServices(businessCtx, {
        environment: config.serviceEnvironment,
        maxActiveRequests: config.skillProxyMaxActiveRequests,
        maxBufferedRequestBytes: config.skillProxyMaxBufferedRequestBytes,
        requestTimeoutMs: config.skillProxyRequestTimeoutMs,
      })
      businessCtx.effect(() => () => services.dispose(), 'insight-desktop: authenticated business services')
    })
    yield businessFiber.dispose
  }, 'insight-desktop: account and business consumers')
  try {
    await taskFiber
    await accountFiber
    await gatewayFiber
    await businessFiber
  } catch (error) {
    await dispose()
    throw error
  }
}
