import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InsightLogInput, InsightMetricInput, InsightTelemetryAccountContext } from '@insight-ai/product-analytics'
import type { AuthEnvironment } from '../src/shared/auth-contracts.ts'
import { createDesktopTelemetry } from '../src/desktop/analytics.ts'

const roots: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture(previous = false, startup?: Promise<undefined>, environment: AuthEnvironment = 'test') {
  vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', environment)
  const root = await mkdtemp(join(tmpdir(), 'insight-desktop-analytics-'))
  roots.push(root)
  if (previous) {
    const directory = join(root, 'insight-analytics-main-running')
    await mkdir(directory)
    await writeFile(join(directory, '2147483647-00000000-0000-0000-0000-000000000001.json'), JSON.stringify({ version: 1, pid: 2147483647 }))
  }
  const app = Object.assign(new EventEmitter(), { getPath: () => root, getAppPath: () => root })
  const sender = { record: vi.fn((_record: InsightLogInput, _account?: InsightTelemetryAccountContext) => {}),
    metric: vi.fn((_sample: InsightMetricInput, _account?: InsightTelemetryAccountContext) => {}),
    shutdown: vi.fn(async () => {}), sampleIntervalMillis: 1000 }
  const reportFailure = vi.fn()
  const telemetry = createDesktopTelemetry({ app, sender: startup === undefined ? Promise.resolve(sender) : startup.then(() => sender),
    serviceVersion: '1.2.3',
    runtimeVersion: '2.3.4', uptimeMillis: () => 50, now: () => 100, rss: () => 4096,
    reportFailure, maxPendingRecords: 32 })
  await Promise.resolve()
  return { app, sender, telemetry, reportFailure }
}

function window(url: string) {
  const contents = Object.assign(new EventEmitter(), { getURL: () => url })
  let destroyed = false
  return new class extends EventEmitter {
    get webContents() {
      if (destroyed) throw new TypeError('Object has been destroyed')
      return contents
    }
    close(): void {
      destroyed = true
      this.emit('closed')
    }
  }()
}

describe('desktop analytics observations', () => {
  it.each(['test', 'production'] as const)('records launch in %s before login and retains the environment after revocation', async (environment) => {
    const { app, sender, telemetry } = await fixture(false, undefined, environment)
    try {
      expect(sender.record).toHaveBeenCalledWith(expect.objectContaining({ eventName: 'desktop_app_launch' }), { environment })
      telemetry.bindAccountContext(() => ({ userId: 'account', environment: environment === 'test' ? 'production' : 'test' }))
      app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' })
      telemetry.bindAccountContext(() => undefined)
      app.emit('child-process-gone', {}, { type: 'GPU', reason: 'oom' })
      expect(sender.metric.mock.calls.map(([, account]) => account)).toEqual([
        { userId: 'account', environment }, { environment },
      ])
    } finally { await telemetry.dispose() }
  })

  it('copies the authenticated account at occurrence and stops attribution immediately on revocation', async () => {
    const { app, sender, telemetry } = await fixture()
    let account: { userId: string; environment: string } | undefined = { userId: 'account-a', environment: 'test' }
    telemetry.bindAccountContext(() => account)
    app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' })
    account.userId = 'account-b'
    account.environment = 'production'
    app.emit('child-process-gone', {}, { type: 'GPU', reason: 'oom' })
    account = undefined
    app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' })
    expect(sender.metric.mock.calls.map(([, context]) => context)).toEqual([
      { userId: 'account-a', environment: 'test' },
      { userId: 'account-b', environment: 'test' },
      { environment: 'test' },
    ])
    await telemetry.dispose()
  })

  it('does not backfill a later account into pre-login observations buffered before sender startup', async () => {
    const startup = Promise.withResolvers<undefined>()
    const { app, sender, telemetry } = await fixture(false, startup.promise)
    const workspace = window('dsh-app://app/index.html')
    try {
      app.emit('browser-window-created', {}, workspace)
      workspace.emit('show')
      telemetry.bindAccountContext(() => ({ userId: 'later-account', environment: 'test' }))
      startup.resolve(undefined)
      await vi.waitFor(() => {
        expect(sender.metric).toHaveBeenCalledWith(expect.objectContaining({ name: 'main_window_visible_ms' }),
          { environment: 'test' })
      })
      expect(sender.record).toHaveBeenCalledWith(expect.objectContaining({ eventName: 'desktop_app_launch' }),
        { environment: 'test' })
    } finally {
      startup.resolve(undefined)
      await telemetry.dispose()
    }
  })

  it('detaches a destroyed login window without reading its native properties and keeps observing the workspace', async () => {
    const { app, sender, telemetry } = await fixture()
    const login = window('file:///login.html')
    const contents = login.webContents
    try {
      app.emit('browser-window-created', {}, login)
      login.emit('show')
      expect(contents.listenerCount('render-process-gone')).toBe(1)
      expect(() => { login.close() }).not.toThrow()
      expect(login.listenerCount('show')).toBe(0)
      expect(login.listenerCount('closed')).toBe(0)
      expect(contents.listenerCount('render-process-gone')).toBe(0)

      const workspace = window('dsh-app://app/index.html')
      const workspaceContents = workspace.webContents
      app.emit('browser-window-created', {}, workspace)
      workspace.emit('show')
      expect(sender.metric).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'main_window_visible_ms' }),
        { environment: 'test' })
      await telemetry.dispose()
      expect(workspaceContents.listenerCount('render-process-gone')).toBe(0)
      expect(() => { workspace.close() }).not.toThrow()
    } finally { await telemetry.dispose() }
  })

  it('reports workspace first show, failures, actual RSS and update clicks, then detaches', async () => {
    vi.useFakeTimers()
    const { app, sender, telemetry, reportFailure } = await fixture()
    const login = window('file:///login.html')
    const workspace = window('dsh-app://app/index.html')
    app.emit('browser-window-created', {}, login)
    login.emit('show')
    app.emit('browser-window-created', {}, workspace)
    workspace.emit('show')
    workspace.emit('show')
    workspace.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    app.emit('child-process-gone', {}, { type: 'GPU', reason: 'killed' })
    app.emit('child-process-gone', {}, { type: 'GPU', reason: 'launch-failed' })
    app.emit('child-process-gone', {}, { type: 'GPU', reason: 'abnormal-exit' })
    app.emit('child-process-gone', {}, { type: 'GPU', reason: 'clean-exit' })
    telemetry.upgradeClick()
    telemetry.installRestartClick()
    vi.advanceTimersByTime(1000)
    expect(sender.record.mock.calls.map(([event]) => event.eventName)).toEqual([
      'desktop_app_launch', 'insight.process/termination-observed', 'insight.process/termination-observed',
      'insight.process/termination-observed', 'desktop_upgrade_click', 'desktop_upgrade_install_restart_click',
    ])
    expect(sender.record).toHaveBeenCalledWith(expect.objectContaining({ channel: 'runtime',
      attributes: { stage: 'child', reason: 'killed', classification: 'unknown' } }), { environment: 'test' })
    for (const [record] of sender.record.mock.calls.filter(([record]) => record.channel === 'runtime')) {
      expect(record).not.toHaveProperty('body')
    }
    expect(sender.metric.mock.calls.map(([sample]) => [sample.name, sample.value, sample.attributes])).toEqual([
      ['main_window_visible_ms', 50, { stage: 'workspace', is_cold_start: true }],
      ['crash_count', 1, { stage: 'renderer', reason: 'crashed' }],
      ['main_process_rss_bytes', 4096, undefined],
    ])
    await telemetry.dispose()
    expect(sender.shutdown).toHaveBeenCalledOnce()
    expect(app.listenerCount('browser-window-created')).toBe(0)
    expect(workspace.listenerCount('show')).toBe(0)
    expect(reportFailure).not.toHaveBeenCalled()
  })

  it('reports an unclean previous run and removes the recovered marker after admission without waiting for dispose', async () => {
    const { app, sender, telemetry } = await fixture(true)
    expect(sender.metric).toHaveBeenCalledWith(expect.objectContaining({ name: 'unclean_exit_count',
      attributes: { stage: 'main', reason: 'unknown' } }), { environment: 'unknown' })
    expect(sender.metric.mock.calls.map(([sample]) => sample.name)).not.toContain('crash_count')
    await vi.waitFor(async () => {
      const files = await readdir(join(app.getPath(), 'insight-analytics-main-running'))
      expect(files.some(name => name.startsWith('2147483647-'))).toBe(false)
    })
    await telemetry.dispose()
  })

  it('does not report another live desktop process as an unclean exit', async () => {
    const { app, sender, telemetry } = await fixture()
    const other = createDesktopTelemetry({ app, sender: Promise.resolve(sender), serviceVersion: '1.2.3',
      uptimeMillis: () => 0, now: () => 0, rss: () => 0, reportFailure: () => {}, maxPendingRecords: 32 })
    await Promise.resolve()
    expect(sender.metric.mock.calls.map(([sample]) => sample.name)).not.toContain('unclean_exit_count')
    await other.dispose()
    await telemetry.dispose()
  })

  it('clears its normal-exit marker before the sender finishes shutting down', async () => {
    const { app, sender, telemetry } = await fixture()
    let finish = (): void => {}
    sender.shutdown.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve }))
    const disposing = telemetry.dispose()
    expect(await readdir(join(app.getPath(), 'insight-analytics-main-running'))).toEqual([])
    finish()
    await disposing
  })
})
