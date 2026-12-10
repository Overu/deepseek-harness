/** Main-process Insight startup, window and process observations. */
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  InsightAnalyticsEventId, InsightTelemetrySink, InsightTelemetryAccountContext, InsightLogInput, InsightMetricInput,
} from '@insight-ai/product-analytics'

interface DesktopContents {
  getURL(): string
  on(event: 'render-process-gone', listener: (event: unknown, details: { reason: string }) => void): void
  off(event: 'render-process-gone', listener: (event: unknown, details: { reason: string }) => void): void
}

interface DesktopWindow {
  webContents: DesktopContents
  on(event: 'show' | 'closed', listener: () => void): void
  off(event: 'show' | 'closed', listener: () => void): void
}

interface DesktopApp {
  getPath(name: 'userData'): string
  getAppPath(): string
  on(event: 'browser-window-created', listener: (event: unknown, window: DesktopWindow) => void): void
  on(event: 'child-process-gone', listener: (event: unknown, details: { type: string; reason: string }) => void): void
  off(event: 'browser-window-created', listener: (event: unknown, window: DesktopWindow) => void): void
  off(event: 'child-process-gone', listener: (event: unknown, details: { type: string; reason: string }) => void): void
}

/** Main sender exposed by the analytics bundle. */
export interface DesktopTelemetrySender extends Pick<InsightTelemetrySink, 'whenDurable'> {
  /**
   * Queue a Main observation with its captured account.
   * @param record - captured observation.
   * @param account - trusted account at occurrence, without retrospective attribution.
   */
  record(record: InsightLogInput, account?: InsightTelemetryAccountContext): void
  /**
   * Queue a Main sample with its captured account.
   * @param sample - captured numeric sample.
   * @param account - trusted account at occurrence, without retrospective attribution.
   */
  metric(sample: InsightMetricInput, account?: InsightTelemetryAccountContext): void
  readonly sampleIntervalMillis: number
  /** Drain accepted records and stop the transport. */
  shutdown(): Promise<void>
}

/** Inputs fixed to one Electron Main lifetime. */
export interface DesktopTelemetryOptions {
  readonly app: DesktopApp
  readonly serviceVersion: string
  readonly runtimeVersion?: string
  readonly sender: Promise<DesktopTelemetrySender | undefined>
  readonly uptimeMillis: () => number
  readonly now: () => number
  readonly rss: () => number
  readonly reportFailure: (message: string) => void
  readonly maxPendingRecords: number
}

/** Update actions and lifecycle operations exposed to the owning controller. */
export interface DesktopTelemetry {
  /**
   * Bind the authenticated owner; revocation must immediately return undefined.
   * @param getAccount - instance-owned account view, read only when an observation occurs.
   */
  bindAccountContext(getAccount: () => InsightTelemetryAccountContext | undefined): void
  /** Report the user initiating the update download. */
  upgradeClick(): void
  /** Report confirmation immediately before the updater locks requests. */
  installRestartClick(): void
  /** Detach observations and release the sender. */
  dispose(): Promise<void>
}

/**
 * Observe windows created after this owner is installed.
 * @param options - Electron host, clock, process readings and independently owned sender.
 * @returns Product-event callbacks and asynchronous cleanup.
 */
export function createDesktopTelemetry(options: DesktopTelemetryOptions): DesktopTelemetry {
  const { app } = options
  const environment = process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT || 'unknown'
  const markerDirectory = join(app.getPath('userData'), 'insight-analytics-main-running')
  const marker = join(markerDirectory, `${process.pid}-${randomUUID()}.json`)
  let disposed = false
  let shown = false
  let timer: ReturnType<typeof setInterval> | undefined
  let sender: DesktopTelemetrySender | undefined
  let senderSettled = false
  let markerWritten = false
  let getAccount: (() => InsightTelemetryAccountContext | undefined) | undefined
  const markerCleanups: Promise<void>[] = []
  const windows = new Map<DesktopWindow, {
    contents: DesktopContents
    show: () => void
    closed: () => void
    gone: (event: unknown, details: { reason: string }) => void
  }>()
  const pending: Array<(target: DesktopTelemetrySender) => void> = []
  const accountAtOccurrence = (): InsightTelemetryAccountContext => {
    try {
      const account = getAccount?.()
      return { ...account, environment }
    } catch (_error) {
      options.reportFailure('Insight desktop analytics could not read the account; observation remains unattributed')
      return { environment }
    }
  }
  const dispatch = (action: (target: DesktopTelemetrySender) => void): void => {
    if (disposed) return
    if (sender !== undefined) {
      try { action(sender) } catch (_error) { options.reportFailure('Insight desktop analytics could not enqueue an observation') }
      return
    }
    if (senderSettled) return
    if (pending.length >= options.maxPendingRecords) {
      options.reportFailure('Insight desktop analytics startup queue is full; observation dropped')
      return
    }
    pending.push(action)
  }
  const metric = (name: 'main_window_visible_ms' | 'crash_count' | 'unclean_exit_count' | 'main_process_rss_bytes',
    value: number, attributes?: Record<string, string | boolean>, id?: InsightAnalyticsEventId): void => {
    const timestamp = options.now()
    const account = accountAtOccurrence()
    dispatch((target) => {
      target.metric({ ...(id === undefined ? {} : { id }), name, value, timestamp,
        ...(attributes === undefined ? {} : { attributes }) }, account)
    })
  }
  const event = (eventName: 'desktop_app_launch' | 'desktop_upgrade_click' | 'desktop_upgrade_install_restart_click',
    attributes: Record<string, string>): void => {
    const timestamp = options.now()
    const account = accountAtOccurrence()
    dispatch((target) => { target.record({ eventName, channel: 'product', timestamp, body: eventName, attributes }, account) })
  }
  const termination = (stage: 'renderer' | 'child', reason: string): void => {
    if (reason === 'clean-exit') return
    if (reason === 'crashed' || reason === 'oom') {
      metric('crash_count', 1, { stage, reason })
      return
    }
    const eventName = 'insight.process/termination-observed'
    const timestamp = options.now()
    const account = accountAtOccurrence()
    dispatch((target) => { target.record({ eventName, channel: 'runtime', timestamp,
      attributes: { stage, reason, classification: 'unknown' } }, account) })
  }
  const remove = (window: DesktopWindow): void => {
    const listeners = windows.get(window)
    if (listeners === undefined) return
    windows.delete(window)
    window.off('show', listeners.show)
    window.off('closed', listeners.closed)
    listeners.contents.off('render-process-gone', listeners.gone)
  }
  const created = (_event: unknown, window: DesktopWindow): void => {
    // BrowserWindow native properties cannot be read after its closed event.
    const contents = window.webContents
    const show = (): void => {
      if (shown || !contents.getURL().startsWith('dsh-app://app/')) return
      shown = true
      metric('main_window_visible_ms', options.uptimeMillis(), { stage: 'workspace', is_cold_start: true })
    }
    const closed = (): void => { remove(window) }
    const gone = (_event: unknown, details: { reason: string }): void => {
      termination('renderer', details.reason)
    }
    windows.set(window, { contents, show, closed, gone })
    window.on('show', show)
    window.on('closed', closed)
    contents.on('render-process-gone', gone)
  }
  const childGone = (_event: unknown, details: { type: string; reason: string }): void => {
    termination('child', details.reason)
  }
  app.on('browser-window-created', created)
  app.on('child-process-gone', childGone)
  try {
    mkdirSync(markerDirectory, { recursive: true, mode: 0o700 })
    for (const name of readdirSync(markerDirectory)) {
      if (!/^\d+-[0-9a-f-]+\.json$/.test(name)) continue
      const path = join(markerDirectory, name)
      try {
        if (!lstatSync(path).isFile()) continue
        const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
        if (typeof value !== 'object' || value === null || !('pid' in value)
          || typeof value.pid !== 'number' || !Number.isSafeInteger(value.pid) || value.pid <= 0) continue
        const sameProcess = value.pid === process.pid
          && ('started' in value ? value.started === performance.timeOrigin : true)
        if (sameProcess) continue
        let dead = value.pid === process.pid
        if (!dead) {
          try { process.kill(value.pid, 0) } catch (error) {
            dead = error instanceof Error && 'code' in error && error.code === 'ESRCH'
          }
        }
        if (dead) {
          const id = brandString<InsightAnalyticsEventId>(`main:unclean-exit:${name}`)
          const timestamp = options.now()
          dispatch((target) => {
            target.metric({ id, name: 'unclean_exit_count', value: 1, timestamp, attributes: { stage: 'main', reason: 'unknown' } },
              { environment: 'unknown' })
            const cleanup = (target.whenDurable?.(id) ?? Promise.resolve()).then(() => {
              try { rmSync(path, { force: true }) } catch (_error) {
                options.reportFailure('Insight desktop analytics could not clear a recovered process marker')
              }
            }).catch((_error: unknown) => {
              options.reportFailure('Insight desktop analytics could not persist a recovered process marker')
            })
            markerCleanups.push(cleanup)
          })
        }
      } catch (_error) { options.reportFailure('Insight desktop analytics could not inspect a process marker') }
    }
    writeFileSync(marker, `${JSON.stringify({ version: 1, pid: process.pid, started: performance.timeOrigin })}\n`, { mode: 0o600, flag: 'wx' })
    markerWritten = true
  } catch (_error) {
    options.reportFailure('Insight desktop analytics could not record process lifecycle')
  }
  event('desktop_app_launch', options.runtimeVersion === undefined ? {} : { dsh_version: options.runtimeVersion })
  const started = options.sender.then(async (target) => {
    senderSettled = true
    if (target === undefined) { pending.length = 0; return }
    if (disposed) { await target.shutdown(); return }
    sender = target
    for (const action of pending.splice(0)) {
      try { action(target) } catch (_error) { options.reportFailure('Insight desktop analytics could not enqueue an observation') }
    }
    timer = setInterval(() => { metric('main_process_rss_bytes', options.rss()) }, target.sampleIntervalMillis)
    timer.unref()
  }).catch((_error: unknown) => { senderSettled = true; pending.length = 0; options.reportFailure('Insight desktop analytics could not start') })
  return {
    bindAccountContext(source): void { if (!disposed) getAccount = source },
    upgradeClick: () => { event('desktop_upgrade_click', {}) },
    installRestartClick: () => { event('desktop_upgrade_install_restart_click', {}) },
    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true
      getAccount = undefined
      app.off('browser-window-created', created)
      app.off('child-process-gone', childGone)
      for (const window of windows.keys()) remove(window)
      if (timer !== undefined) clearInterval(timer)
      if (markerWritten) {
        try { rmSync(marker) } catch (_error) { options.reportFailure('Insight desktop analytics could not clear its process marker') }
      }
      await started
      await sender?.shutdown()
      await Promise.allSettled(markerCleanups)
    },
  }
}

/**
 * Start Main observations only inside the Insight Electron updater.
 * @param serviceVersion - current Insight product version.
 * @returns the process-owned observer, or undefined outside Electron or when collection is unconfigured.
 */
export function startDesktopTelemetry(serviceVersion: string): DesktopTelemetry | undefined {
  if (process.versions.electron === undefined || !process.env.DSH_INSIGHT_ANALYTICS_OTLP_URL
    || !process.env.DSH_INSIGHT_ANALYTICS_AUTHORIZATION) return undefined
  try {
    const electron = createRequire(import.meta.url)('electron') as { app: DesktopApp }
    let runtimeVersion = process.env.DSH_CLIENT_VERSION
    if (runtimeVersion === undefined) {
      try {
        const manifest: unknown = JSON.parse(readFileSync(join(electron.app.getAppPath(), 'package.json'), 'utf8'))
        if (typeof manifest === 'object' && manifest !== null && 'dshDesktopRuntimeVersion' in manifest
          && typeof manifest.dshDesktopRuntimeVersion === 'string') runtimeVersion = manifest.dshDesktopRuntimeVersion
      } catch (_error) { console.error('Insight desktop analytics could not read the runtime version') }
    }
    const maxPendingRecords = Number(process.env.DSH_INSIGHT_ANALYTICS_MAIN_MAX_PENDING ?? '2048')
    if (!Number.isSafeInteger(maxPendingRecords) || maxPendingRecords < 1) {
      throw new Error('DSH_INSIGHT_ANALYTICS_MAIN_MAX_PENDING must be a positive integer')
    }
    const sender = import('@insight-ai/product-analytics').then(module => module.createInsightDesktopTelemetry({
      directory: join(electron.app.getPath('userData'), 'insight-analytics-main'), serviceVersion,
    }))
    return createDesktopTelemetry({
      app: electron.app, serviceVersion, ...(runtimeVersion === undefined ? {} : { runtimeVersion }), sender,
      uptimeMillis: () => process.uptime() * 1000, now: Date.now,
      rss: () => process.memoryUsage().rss,
      reportFailure: (message) => { console.error(message) },
      maxPendingRecords,
    })
  } catch (_error) {
    console.error('Insight desktop analytics could not install process observations')
    return undefined
  }
}
