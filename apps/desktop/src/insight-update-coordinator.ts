/** Electron transport and native update events adapted to Insight product policy. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import electronUpdater, { type AppUpdater } from 'electron-updater'
import type { AppUpdaterEvents } from 'electron-updater/out/AppUpdater.js'
import {
  InsightUpdateCoordinator as ProductUpdateCoordinator,
  type InsightUpdateFeedIdentity, type InsightUpdateDriver, type InsightUpdateNativeEvents,
} from '@insight-ai/desktop-integration/desktop'
import { DesktopUpdateCoordinator } from './update-coordinator.ts'
import { DesktopUpdateHttpExecutor } from './updates/electron-updater/http-executor.ts'
import type { DesktopUpdateState } from './ipc.ts'

/** One trusted custom updater source configured atomically with its check. */
export interface InsightUpdateFeed extends InsightUpdateFeedIdentity {
  /** Public electron-updater custom-provider configuration. */
  readonly options: Extract<Parameters<AppUpdater['setFeedURL']>[0], { provider: 'custom' }>
}

/** Bind the product coordinator to the sole process-owned Electron updater. */
export class InsightUpdateCoordinator extends ProductUpdateCoordinator<InsightUpdateFeed, DesktopUpdateState> {
  /** Native state, including desktop-owned diagnostic fields. */
  override get state(): DesktopUpdateState { return super.state }

  /**
   * @param publish - Receives live update states.
   * @param beforeRestart - Authorizes and completes shutdown before installation.
   * @param updater - Sole process-owned Electron updater.
   * @param enabled - Whether this application has a packaged update source.
   * @param currentVersion - Installed Insight product version.
   */
  constructor(
    publish: (state: DesktopUpdateState) => DesktopUpdateState,
    beforeRestart: () => Promise<boolean>,
    updater: AppUpdater = electronUpdater.autoUpdater,
    enabled: () => boolean = () => app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml')),
    currentVersion: () => string = () => app.getVersion(),
  ) {
    super(publish, new ElectronUpdateDriver(updater, beforeRestart, enabled, currentVersion))
    if (updater === electronUpdater.autoUpdater) {
      const transportOwner = updater as AppUpdater & { httpExecutor: DesktopUpdateHttpExecutor }
      transportOwner.httpExecutor = new DesktopUpdateHttpExecutor(
        Number(process.env.DSH_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS ?? 60_000),
        (authInfo, callback) => { updater.emit('login', authInfo, callback) },
      )
    }
  }
}

class ElectronUpdateDriver implements InsightUpdateDriver<InsightUpdateFeed, DesktopUpdateState> {
  constructor(
    private readonly source: AppUpdater,
    private readonly beforeRestart: () => Promise<boolean>,
    private readonly enabled: () => boolean,
    private readonly currentVersion: () => string,
  ) {}

  create(feed: InsightUpdateFeed, events: InsightUpdateNativeEvents<DesktopUpdateState>): DesktopUpdateCoordinator {
    const { source, beforeRestart, enabled, currentVersion } = this
    const listeners = new Map<AppUpdaterEvents['update-downloaded'], AppUpdaterEvents['update-downloaded']>()
    const scoped = new Proxy(source, {
      get: (target, key) => {
        if (key === 'checkForUpdates') return async () => {
          target.setFeedURL(feed.options)
          target.allowPrerelease = feed.allowPrerelease
          target.allowDowngrade = false
          const result = await target.checkForUpdates()
          events.checked(result?.updateInfo)
          return result
        }
        if (key === 'on') return <Event extends keyof AppUpdaterEvents>(event: Event, listener: AppUpdaterEvents[Event]) => {
          if (event !== 'update-downloaded') { target.on(event, listener); return scoped }
          const callback = listener as AppUpdaterEvents['update-downloaded']
          const filtered: AppUpdaterEvents['update-downloaded'] = (info) => {
            if (events.acceptsDownloaded(info)) callback(info)
          }
          listeners.set(callback, filtered)
          target.on('update-downloaded', filtered)
          return scoped
        }
        if (key === 'off') return <Event extends keyof AppUpdaterEvents>(event: Event, listener: AppUpdaterEvents[Event]) => {
          if (event !== 'update-downloaded') { target.off(event, listener); return scoped }
          const callback = listener as AppUpdaterEvents['update-downloaded']
          target.off('update-downloaded', listeners.get(callback) ?? callback)
          listeners.delete(callback)
          return scoped
        }
        const value: unknown = Reflect.get(target, key, target)
        if (typeof value === 'function') {
          const bound: unknown = value.bind(target)
          return bound
        }
        return value
      },
    })
    return new DesktopUpdateCoordinator((state) => { events.publish(state); return state }, beforeRestart,
      scoped, enabled, currentVersion)
  }
}
