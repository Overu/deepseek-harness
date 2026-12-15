/** Manage sign-out, credential expiry and environment switches for one authenticated workspace. */
import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent, type RelaunchOptions } from 'electron'
import { INSIGHT_DESKTOP_IPC } from '@insight-ai/desktop-integration/protocol'
import { closeInsightAccount } from './insight-account-exit.ts'
import { insightDeveloperEnabled } from './insight-developer.ts'
import type { InsightDesktopContext } from './insight-startup.ts'

interface Workspace {
  window(): BrowserWindow | undefined
  assertSender(event: IpcMainInvokeEvent): void
  confirm(): Promise<boolean>
  disconnect(): void
  stop: readonly (() => Promise<void>)[]
  isQuitting(): boolean
  relaunch(options?: RelaunchOptions): void
  failed(error: unknown): void
}

/**
 * Register authenticated account IPC until quit. Expiration takes priority over a pending sign-out prompt.
 * @param insight - Active account and its credential lifetime.
 * @param workspace - Main-owned resources that must stop before another account can start.
 * @returns The environment switch action in developer builds only.
 */
export function bindInsightWorkspaceAccount(
  insight: InsightDesktopContext,
  workspace: Workspace,
): ((options: RelaunchOptions) => Promise<void>) | undefined {
  let leavingAccount: Promise<void> | undefined
  let forceAccountExit = false
  const forcedExit = Promise.withResolvers<void>()
  const leaveAccount = (confirm: boolean, restart = () => { workspace.relaunch() }): Promise<void> => {
    if (!confirm) { forceAccountExit = true; forcedExit.resolve() }
    leavingAccount ??= (async () => {
      if (confirm) {
        const approved = await Promise.race([workspace.confirm(), forcedExit.promise.then(() => true)])
        if (!approved && !forceAccountExit) return
      }
      await closeInsightAccount({
        revoke: () => {
          insight.closeAdmission()
          workspace.disconnect()
          const mainWindow = workspace.window()
          if (mainWindow !== undefined && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(INSIGHT_DESKTOP_IPC.accountChanged, null)
            mainWindow.hide()
          }
        },
        stop: workspace.stop,
        clearAuthentication: () => insight.clearAuthentication(),
      })
      if (!workspace.isQuitting()) restart()
    })().catch((error: unknown) => {
      workspace.failed(error)
    }).finally(() => { leavingAccount = undefined })
    return leavingAccount
  }
  const stopExpired = insight.onExpired(() => { void leaveAccount(false) })
  ipcMain.handle(INSIGHT_DESKTOP_IPC.accountCurrent, (event) => { workspace.assertSender(event); return insight.summary })
  ipcMain.handle(INSIGHT_DESKTOP_IPC.accountInfo, (event) => { workspace.assertSender(event); return insight.info })
  ipcMain.handle(INSIGHT_DESKTOP_IPC.accountSignOut, async (event) => { workspace.assertSender(event); await leaveAccount(true) })
  app.once('will-quit', () => {
    stopExpired()
    for (const channel of [INSIGHT_DESKTOP_IPC.accountCurrent, INSIGHT_DESKTOP_IPC.accountInfo, INSIGHT_DESKTOP_IPC.accountSignOut]) {
      ipcMain.removeHandler(channel)
    }
  })
  if (!insightDeveloperEnabled) return undefined
  return async (options) => {
    if (leavingAccount === undefined && insight.active && !workspace.isQuitting()) {
      await leaveAccount(false, () => { workspace.relaunch(options) })
    }
  }
}
