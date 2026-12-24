/** Keep a denied model's draft in its Session until the user can send it. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ComposerBlock } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { INSIGHT_MODELS_CHANNEL, INSIGHT_MODEL_ACCESS } from '../shared/model-access.ts'
import { deniedModel } from './locales.ts'

/** Only the advisory status and selection from the native model picker are needed. */
interface ModelDirectories {
  directoryFor(id: SessionId): { store: ObservableSnapshot<{
    readonly status: string
    readonly current: { provider: string; model: string } | null
    readonly routable: boolean | null
  }> }
}

interface ModelConnection {
  rpc: {
    call(channel: string, endpoint: string, model: string, signal: AbortSignal): Promise<{ ok: boolean; value?: unknown }>
  }
}

/**
 * Follow open composers without retaining extra Sessions or fetching a second model catalog.
 * Only a Host-confirmed denial may disable input. The native model picker stays enabled.
 * @param ctx - Insight Client plugin lifetime.
 */
export function installModelAccess(ctx: Context): void {
  ctx.inject(['sessions', 'conversation', 'modelDirectories', 'connection', 'locale'], (scope) => {
    const directories = scope.get('modelDirectories') as ModelDirectories
    const connection = scope.get('connection') as ModelConnection
    const { sessions, conversation } = scope
    const pending = new Set<Promise<void>>()
    const active = new Map<SessionId, { binding: SessionBinding; close: () => void }>()

    function watch(binding: SessionBinding): () => void {
      const id = binding.sessionId
      const directory = directories.directoryFor(id).store
      const blocks = conversation.blocks
      const store = blocks.storeFor(id)
      const own: ComposerBlock = { reason: scope.locale.resolveText(deniedModel) }
      let denied: string | undefined
      let check: { model: string; controller: AbortController } | undefined

      function syncBlock(): void {
        const current = store.getSnapshot()
        if (denied === undefined) {
          if (current === own) blocks.set(id, undefined)
          return
        }
        if (current !== undefined) return
        blocks.set(id, own)
        // Drafts and attachments hide the placeholder. Surface the same reason without editing the draft.
        const input = conversation.input.for(binding.ctx)
        const state = input.state.getSnapshot()
        if (state.draft !== '' || state.attachmentIds.length > 0 || state.claim !== undefined) {
          input.notify('error', own.reason)
        }
      }

      async function verify(model: string, signal: AbortSignal): Promise<void> {
        let result
        try {
          result = await connection.rpc.call(INSIGHT_MODELS_CHANNEL, INSIGHT_MODEL_ACCESS, model, signal)
        } catch (_error) {
          // The Gateway still validates sends when the advisory RPC is unavailable.
          if (signal.aborted) return
        }
        if (signal.aborted || sessions.binding(id) !== binding) return
        denied = result?.ok === true && result.value === 'denied' ? model : undefined
        syncBlock()
      }

      function syncSelection(): void {
        const { current, status, routable } = directory.getSnapshot()
        const model = current?.provider === 'yinsai-gateway' ? current.model : undefined
        const missing = status === 'ready' && routable === false && model !== undefined
        if (missing && check?.model === model) return
        check?.controller.abort()
        check = undefined
        if (denied !== model || routable === true) {
          denied = undefined
          syncBlock()
        }
        if (!missing) return
        const controller = new AbortController()
        check = { model, controller }
        const task = verify(model, controller.signal)
        pending.add(task)
        void task.then(() => pending.delete(task), () => {
          pending.delete(task)
          scope.logger.warn('Insight could not update the model permission hint')
        })
      }

      const stopDirectory = directory.subscribe(syncSelection)
      const stopBlocks = store.subscribe(syncBlock)
      syncSelection()
      return () => {
        stopDirectory()
        stopBlocks()
        check?.controller.abort()
        denied = undefined
        syncBlock()
      }
    }

    function syncViews(): void {
      const visible = new Map<SessionId, SessionBinding>()
      for (const { id } of Object.values(sessions.list.getSnapshot().byId)) {
        const binding = sessions.binding(id)
        if (binding === undefined || (sessions.retainInfo(id).getSnapshot().retainedFacets?.conversation ?? 0) === 0) continue
        visible.set(id, binding)
      }
      for (const [id, view] of active) {
        if (visible.get(id) === view.binding) continue
        view.close()
        active.delete(id)
      }
      for (const [id, binding] of visible) {
        if (!active.has(id)) active.set(id, { binding, close: watch(binding) })
      }
    }

    scope.effect(() => {
      const stop = sessions.list.subscribe(syncViews)
      syncViews()
      return async () => {
        stop()
        for (const view of active.values()) view.close()
        active.clear()
        await Promise.allSettled(pending)
      }
    }, 'insight model permissions for open composers')
  })
}
