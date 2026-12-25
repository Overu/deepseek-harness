/** A missing tab during reconciliation is inconclusive. Only report a failed import or a failed tab render. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { centerUpdatePath } from '../shared/center-update.ts'

/**
 * Request the local account Host without following redirects.
 * @param action - Read current status, report a load failure, or retry recovery.
 * @param signal - Aborted when the requesting component or plugin is disposed.
 * @returns The Host response, including operation conflicts.
 */
export async function centerRequest(action: 'load-error' | 'status' | 'retry', signal: AbortSignal): Promise<Response> {
  const options: RequestInit = {
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  }
  if (action !== 'status') {
    options.method = 'POST'
    options.headers = { 'x-insight-center-update': '1', 'content-type': 'application/json' }
    options.body = '{}'
  }
  return fetch(centerUpdatePath + '/' + action, options)
}

interface ClientModules {
  entries: {
    state: {
      getSnapshot(): { syncing: boolean; failures: readonly { id: string }[] }
      subscribe(listener: () => void): () => void
    }
  }
}

/**
 * Report center tab crashes and each new settled module failure until the account client stops.
 * @param ctx - Desktop integration context with the slot registry injected.
 */
export function watchCenterHealth(ctx: Context): void {
  const lifetime = new AbortController()
  const report = (): void => {
    void centerRequest('load-error', lifetime.signal).catch(() => {
      // The account Host may already be stopping. Settings reads its status independently.
    })
  }
  ctx.effect(() => () => { lifetime.abort() }, 'insight: stop reporting client failures')
  ctx.effect(() => ctx.slots.onEntryError((slot, entry) => {
    if (slot === 'plugins.tab' && 'options' in entry && entry.options.id === 'insight-enterprise') report()
  }), 'insight: center tab failures')
  ctx.inject(['modules'], (client) => {
    const modules: ClientModules = client.get('modules')
    const state = modules.entries.state
    let reported = false
    const observe = (): void => {
      const snapshot = state.getSnapshot()
      if (snapshot.syncing) return
      const failed = snapshot.failures.some(row => row.id === 'dsh-insight-plugin-center')
      if (failed && !reported) report()
      reported = failed
    }
    client.effect(() => state.subscribe(observe), 'insight: center client load failures')
    observe()
  })
}
