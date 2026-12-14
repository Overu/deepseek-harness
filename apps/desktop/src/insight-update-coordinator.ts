/** Insight sources and signed asset identity adapted to the native Desktop updater. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import electronUpdater, { type AppUpdater, type UpdateInfo } from 'electron-updater'
import type { AppUpdaterEvents } from 'electron-updater/out/AppUpdater.js'
import { DesktopUpdateCoordinator } from './update-coordinator.ts'
import { DesktopUpdateHttpExecutor } from './updates/electron-updater/http-executor.ts'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { DesktopUpdateState } from './ipc.ts'

/** One trusted custom updater source configured atomically with its check. */
export interface InsightUpdateFeed {
  /** Stable same-process identity used to serialize checks from one source. */
  readonly id: string
  /** Public electron-updater custom-provider configuration. */
  readonly options: Extract<Parameters<AppUpdater['setFeedURL']>[0], { provider: 'custom' }>
  /** Whether this source may return a prerelease version. */
  readonly allowPrerelease: boolean
}

interface Candidate {
  readonly version: string
  readonly feedId: string
  readonly assetIdentity: string
}

interface CheckOperation {
  readonly feedId: string
  readonly promise: Promise<DesktopUpdateState>
}

type InsightUpdateFailureCode = 'INSIGHT_UPDATE_BUSY' | 'INSIGHT_UPDATE_STALE' | 'INSIGHT_UPDATE_UNAVAILABLE'
  | 'INSIGHT_UPDATE_NOT_READY' | 'INSIGHT_UPDATE_DISPOSED' | 'INSIGHT_UPDATE_METADATA_INVALID'

/** Source admission and product confirmation failures. */
class InsightUpdateError extends HarnessError {
  constructor(code: InsightUpdateFailureCode, message: string) { super(message, code) }
}

/** Owns Insight's source selection while the native coordinator owns download and installation. */
export class InsightUpdateCoordinator {
  private current: DesktopUpdateState = { phase: 'idle' }
  private native: DesktopUpdateCoordinator | undefined
  private candidate: Candidate | undefined
  private checkOperation: CheckOperation | undefined
  private actionOperation: { readonly kind: 'download' | 'install'; readonly promise: Promise<DesktopUpdateState> } | undefined
  private generation = 0
  private disposed = false

  /**
   * @param publish - Receives live update states.
   * @param beforeRestart - Authorizes and completes shutdown before installation.
   * @param updater - Sole process-owned Electron updater.
   * @param enabled - Whether this application has a packaged update source.
   * @param currentVersion - Installed Insight product version.
   */
  constructor(
    private readonly publish: (state: DesktopUpdateState) => DesktopUpdateState,
    private readonly beforeRestart: () => Promise<boolean>,
    private readonly updater: AppUpdater = electronUpdater.autoUpdater,
    private readonly enabled: () => boolean = () => app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml')),
    private readonly currentVersion: () => string = () => app.getVersion(),
  ) {
    if (updater === electronUpdater.autoUpdater) {
      const transportOwner = updater as AppUpdater & { httpExecutor: DesktopUpdateHttpExecutor }
      transportOwner.httpExecutor = new DesktopUpdateHttpExecutor(
        Number(process.env.DSH_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS ?? 60_000),
        (authInfo, callback) => { updater.emit('login', authInfo, callback) },
      )
    }
  }

  /** Latest state published by the active native coordinator. */
  get state(): DesktopUpdateState { return this.current }

  /** Target revision captured by native confirmation dialogs. */
  get revision(): number { return this.generation }

  /**
   * Serialize signed source selection with its native metadata check.
   * @param manual - Whether discovery failures must be published and a different active source queued.
   * @param feed - Trusted Insight source, already selected by the product controller.
   * @returns The selected release or discovery failure.
   */
  async check(manual: boolean, feed: InsightUpdateFeed): Promise<DesktopUpdateState> {
    this.assertLive()
    if (this.actionOperation !== undefined || this.candidate !== undefined) return this.current
    const active = this.checkOperation
    if (active !== undefined && (!manual || active.feedId === feed.id)) {
      const state = await active.promise
      if (manual && state.phase === 'error') this.setState(state)
      return state
    }
    const operation: CheckOperation = {
      feedId: feed.id,
      promise: Promise.resolve(active?.promise).then(() => this.doCheck(feed))
        .finally(() => { if (this.checkOperation === operation) this.checkOperation = undefined }),
    }
    this.checkOperation = operation
    const state = await operation.promise
    if (manual && state.phase === 'error') this.setState(state)
    return state
  }

  /**
   * Forget an unconsumed target so another source can be checked.
   * @param expectedVersion - Version displayed in the product's skip action.
   * @returns The published idle state.
   */
  dismissAvailable(expectedVersion: string): DesktopUpdateState {
    this.assertLive()
    if (this.checkOperation !== undefined) throw new InsightUpdateError('INSIGHT_UPDATE_BUSY', 'desktop update: cannot dismiss an update while checking')
    if (this.actionOperation !== undefined || this.current.phase !== 'available') {
      throw new InsightUpdateError('INSIGHT_UPDATE_BUSY', 'desktop update: cannot dismiss a download or prepared update')
    }
    if (this.candidate?.version !== expectedVersion) throw new InsightUpdateError('INSIGHT_UPDATE_STALE', 'desktop update: available update does not match the dismissal')
    this.retire()
    return this.setState({ phase: 'idle' })
  }

  /**
   * Download the exact source and asset whose version the user confirmed.
   * @param version - Version displayed in the confirmation.
   * @param revision - Target revision captured when confirmation began.
   * @returns Prepared update state or a download failure.
   */
  async download(version: string, revision = this.generation): Promise<DesktopUpdateState> {
    this.assertLive()
    if (revision !== this.generation) return this.current
    if (this.actionOperation?.kind === 'install') return this.current
    if (this.actionOperation !== undefined) return this.actionOperation.promise
    const approved = this.candidate
    const approvedAvailable = this.current.phase === 'available'
    const operation = Promise.resolve().then(async () => {
      await this.checkOperation?.promise
      this.assertLive()
      const selected = this.candidate
      if (selected === undefined || this.native === undefined) throw new InsightUpdateError('INSIGHT_UPDATE_UNAVAILABLE', 'desktop update: no checked update is available')
      if (version !== selected.version || (approvedAvailable && (approved === undefined ||
        approved.feedId !== selected.feedId || approved.assetIdentity !== selected.assetIdentity))) {
        throw new InsightUpdateError('INSIGHT_UPDATE_STALE', 'desktop update: download confirmation is stale')
      }
      return this.native.download(version)
    }).finally(() => { if (this.actionOperation?.promise === operation) this.actionOperation = undefined })
    this.actionOperation = { kind: 'download', promise: operation }
    return operation
  }

  /**
   * Delegate a separately confirmed installation to the native shutdown guard.
   * @param version - Version displayed in the confirmation.
   * @param revision - Target revision captured when confirmation began.
   * @returns Installation handoff or preparation failure.
   */
  async install(version: string, revision = this.generation): Promise<DesktopUpdateState> {
    this.assertLive()
    if (revision !== this.generation) return this.current
    if (this.candidate?.version !== version) throw new InsightUpdateError('INSIGHT_UPDATE_NOT_READY', 'desktop update: confirmed target is not ready')
    if (this.actionOperation?.kind === 'install') return this.actionOperation.promise
    if (this.native === undefined || this.actionOperation !== undefined) throw new InsightUpdateError('INSIGHT_UPDATE_NOT_READY', 'desktop update: confirmed target is not ready')
    const operation = this.native.install(version)
      .finally(() => { if (this.actionOperation?.promise === operation) this.actionOperation = undefined })
    this.actionOperation = { kind: 'install', promise: operation }
    return operation
  }

  /** Stop source discovery and detach native update listeners. */
  dispose(): void {
    this.disposed = true
    this.native?.dispose()
  }

  private assertLive(): void {
    if (this.disposed) throw new InsightUpdateError('INSIGHT_UPDATE_DISPOSED', 'Insight updates are disposed')
  }

  private setState(state: DesktopUpdateState): DesktopUpdateState {
    if (!this.disposed) {
      this.current = state
      this.publish(state)
    }
    return state
  }

  private retire(): void {
    this.native?.dispose()
    this.native = undefined
    this.candidate = undefined
    this.generation++
  }

  private async doCheck(feed: InsightUpdateFeed): Promise<DesktopUpdateState> {
    if (this.disposed) return this.current
    this.retire()
    let checked: UpdateInfo | undefined
    const listeners = new Map<AppUpdaterEvents['update-downloaded'], AppUpdaterEvents['update-downloaded']>()
    const source = this.updater
    const scoped = new Proxy(source, {
      get: (target, key) => {
        if (key === 'checkForUpdates') return async () => {
          target.setFeedURL(feed.options)
          target.allowPrerelease = feed.allowPrerelease
          target.allowDowngrade = false
          const result = await target.checkForUpdates()
          checked = result?.updateInfo
          if (checked !== undefined && !feed.allowPrerelease && checked.version.includes('-')) {
            throw new InsightUpdateError('INSIGHT_UPDATE_METADATA_INVALID', 'desktop update: stable feed contains a prerelease')
          }
          if (checked !== undefined) assetIdentity(checked)
          return result
        }
        if (key === 'on') return <Event extends keyof AppUpdaterEvents>(event: Event, listener: AppUpdaterEvents[Event]) => {
          if (event !== 'update-downloaded') { target.on(event, listener); return scoped }
          const callback = listener as AppUpdaterEvents['update-downloaded']
          const filtered: AppUpdaterEvents['update-downloaded'] = (info) => {
            if (this.candidate !== undefined && matchesAsset(info, this.candidate.assetIdentity)) callback(info)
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
        const value = Reflect.get(target, key, target)
        if (typeof value === 'function') return value.bind(target)
        return value
      },
    })
    const native = new DesktopUpdateCoordinator(state => this.setState(state), this.beforeRestart,
      scoped, this.enabled, this.currentVersion)
    this.native = native
    const state = await native.check()
    if (this.disposed) return this.current
    if (state.phase === 'available' && checked !== undefined) {
      this.candidate = { version: checked.version, feedId: feed.id, assetIdentity: assetIdentity(checked) }
    }
    return state
  }
}

/** Exact checked payload identity, including its version, URL, digest and byte count. */
function assetIdentity(info: UpdateInfo): string {
  if (!Array.isArray(info.files) || info.files.length === 0) {
    throw new InsightUpdateError('INSIGHT_UPDATE_METADATA_INVALID', 'desktop update: custom provider returned no update asset')
  }
  return JSON.stringify({ version: info.version, files: info.files.map(file => ({
    url: file.url, sha512: file.sha512, size: file.size,
  })) })
}

/** Malformed completion metadata cannot authorize installation. */
function matchesAsset(info: UpdateInfo, expected: string): boolean {
  try { return assetIdentity(info) === expected } catch (_invalidMetadata) { return false }
}
