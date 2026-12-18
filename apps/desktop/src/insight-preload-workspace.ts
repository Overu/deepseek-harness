/** Insight workspace APIs exposed by the sandboxed Desktop preload. */
import { ipcRenderer } from 'electron'
import { INSIGHT_DESKTOP_IPC, type InsightAccountApi, type NotificationBridge } from '@insight-ai/desktop-integration/protocol'
import { SCHEME, type DshDesktopProductApi } from './ipc.ts'

/**
 * Limit update actions to signed Insight releases.
 * @param product - Trusted desktop API.
 * @returns The product API without channel selection.
 */
export function createInsightProductApi(product: DshDesktopProductApi): Omit<DshDesktopProductApi, 'updates'> & {
  readonly notifications: NotificationBridge
  readonly updates: Omit<DshDesktopProductApi['updates'], 'channels'>
} {
  return {
    ...product,
    notifications: {
      update: view => ipcRenderer.invoke(INSIGHT_DESKTOP_IPC.notificationView, view),
      onActivate(listener) {
        const receive = (_event: Electron.IpcRendererEvent, id: Parameters<typeof listener>[0]): void => { listener(id) }
        ipcRenderer.on(INSIGHT_DESKTOP_IPC.notificationActivate, receive)
        return () => { ipcRenderer.off(INSIGHT_DESKTOP_IPC.notificationActivate, receive) }
      },
    },
    updates: {
      status: product.updates.status,
      open: product.updates.open,
      subscribe: product.updates.subscribe,
    },
  }
}

/**
 * Check the product launch flag and the current frame's origin.
 * @returns Whether the main workspace may access account actions.
 */
export function insightWorkspaceDocument(): boolean {
  return process.argv.includes('--insight-desktop=1')
    && process.isMainFrame
    && location.protocol === `${SCHEME}:`
    && location.hostname === 'app'
}

/**
 * Expose account presentation and sign-out to the authenticated workspace.
 * @returns Account IPC methods without credential access.
 */
export function createInsightAccountApi(): InsightAccountApi {
  return {
    current: () => ipcRenderer.invoke(INSIGHT_DESKTOP_IPC.accountCurrent),
    subscribe: (listener) => {
      const receive = (_event: Electron.IpcRendererEvent, summary: Awaited<ReturnType<InsightAccountApi['current']>>): void => {
        listener(summary)
      }
      ipcRenderer.on(INSIGHT_DESKTOP_IPC.accountChanged, receive)
      return () => { ipcRenderer.off(INSIGHT_DESKTOP_IPC.accountChanged, receive) }
    },
    signOut: () => ipcRenderer.invoke(INSIGHT_DESKTOP_IPC.accountSignOut),
    info: () => ipcRenderer.invoke(INSIGHT_DESKTOP_IPC.accountInfo),
  }
}
