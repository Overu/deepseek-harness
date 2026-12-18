import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopUpdateState } from '../src/ipc.ts'
import { resolveInsightUpdate } from '@insight-ai/desktop-integration/desktop'
import { insightUpdateFeed } from '../src/insight-update-provider.ts'
import { fetchInsightUpdate } from '../src/insight-update-fetch.ts'

const fixture = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, getVersion: () => '1.0.9', getPath: () => 'fixture-user-data',
  })
  const dialog = { showMessageBox: vi.fn() }
  const menu = { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn(() => ({})) }
  const coordinator = {
    instances: [] as Array<{
      state: DesktopUpdateState
      publish: (state: DesktopUpdateState) => DesktopUpdateState
      beforeRestart: () => Promise<boolean>
      enabled: boolean
      disposed: boolean
      dispose: () => void
    }>,
  }
  const controller = {
    bindAnalyticsAccount: vi.fn(),
    recordInstallRestart: vi.fn(),
    automaticCheck: vi.fn(async () => {}), updateState: vi.fn(), dispose: vi.fn(), snapshot: { phase: 'idle' },
    checkForUpdates: vi.fn(async () => {}), checkCandidate: vi.fn(async () => {}), download: vi.fn(async () => {}),
    install: vi.fn(async () => {}), fullInstaller: vi.fn(async () => {}), skip: vi.fn(async () => {}),
    options: undefined as undefined | { coordinator: {
      check(track: 'stable' | 'candidate', manual: boolean): Promise<DesktopUpdateState>
      install(version: string): Promise<DesktopUpdateState>
    } },
  }
  const schedule = { instances: [] as Array<{ check: ReturnType<typeof vi.fn>; dispose: () => void }> }
  const window = { open: vi.fn(async () => {}), publish: vi.fn(), dispose: vi.fn(), confirmationWindow: vi.fn() }
  return { app, dialog, menu, coordinator, controller, schedule, window }
})

vi.mock('electron', () => ({
  app: fixture.app, dialog: fixture.dialog, Menu: fixture.menu,
  net: { fetch: vi.fn() }, shell: { openExternal: vi.fn() },
}))
vi.mock('electron-updater', () => ({ default: { autoUpdater: { disableDifferentialDownload: false } } }))
vi.mock('../src/insight-update-coordinator.ts', () => ({
  InsightUpdateCoordinator: class {
    readonly entry: {
      state: DesktopUpdateState
      publish: (state: DesktopUpdateState) => DesktopUpdateState
      beforeRestart: () => Promise<boolean>
      enabled: boolean
      disposed: boolean
      dispose: () => void
    }
    constructor(
      publish: (state: DesktopUpdateState) => DesktopUpdateState,
      beforeRestart: () => Promise<boolean>,
      _updater: unknown,
      enabled: () => boolean,
    ) {
      const dispose = vi.fn(() => { this.entry.disposed = true })
      const updatesEnabled = enabled()
      this.entry = { state: { phase: 'idle' }, publish, beforeRestart, disposed: false,
        enabled: updatesEnabled, dispose }
      fixture.coordinator.instances.push(this.entry)
    }
    get state() { return this.entry.state }
    async check() {
      if (!this.entry.enabled) throw new Error('desktop update: this application has no packaged update source')
      return this.entry.state
    }
    async download() { return this.entry.state }
    async install(version: string): Promise<DesktopUpdateState> {
      this.entry.state = { phase: 'installing', version }
      return await this.entry.beforeRestart() ? this.entry.state : { phase: 'ready', version }
    }
    dispose() { this.entry.dispose() }
  },
}))
vi.mock('../src/update-schedule.ts', () => ({
  resolveDesktopUpdateScheduleConfig: () => ({ intervalMs: 1, maxBackoffMs: 1, jitter: 0 }),
  DesktopUpdateSchedule: class {
    private readonly entry = { check: vi.fn(async () => { await this.updates.check() }), dispose: vi.fn() }
    constructor(private readonly updates: { check: () => Promise<DesktopUpdateState> }) { fixture.schedule.instances.push(this.entry) }
    check() { return this.entry.check() }
    dispose() { this.entry.dispose() }
  },
}))
vi.mock('../src/insight-update-provider.ts', () => ({ insightUpdateFeed: vi.fn(() => ({ id: 'fixture', options: {}, allowPrerelease: false })) }))
vi.mock('../src/insight-update-window.ts', () => ({ createInsightUpdateWindow: () => fixture.window }))
vi.mock('@insight-ai/desktop-integration/desktop', async importOriginal => ({
  insightNativeUpdateState: (await importOriginal<typeof import('@insight-ai/desktop-integration/desktop')>()).insightNativeUpdateState,
  InsightUpdateStateStore: class { constructor(...args: unknown[]) { void args.length } async acceptRollout() { return true } },
  readInsightUpdateDistribution: vi.fn(async () => ({ origin: 'https://updates.example.com', publicKeyPem: 'fixture' })),
  resolveInsightUpdate: vi.fn(),
  createInsightUpdateController: vi.fn((options: { coordinator: {
    check(track: 'stable' | 'candidate', manual: boolean): Promise<DesktopUpdateState>
    install(version: string): Promise<DesktopUpdateState>
  } }) => {
    fixture.controller.options = options
    return fixture.controller
  }),
}))

const { createInsightDesktopUpdates } = await import('../src/insight-updates.ts')

beforeEach(() => {
  vi.stubGlobal('process', { ...process, platform: 'darwin', arch: 'arm64', resourcesPath: 'fixture-resources' })
  fixture.app.removeAllListeners()
  fixture.app.isPackaged = true
  fixture.controller.options = undefined
  fixture.coordinator.instances.length = 0
  fixture.schedule.instances.length = 0
  fixture.dialog.showMessageBox.mockReset()
  fixture.dialog.showMessageBox.mockResolvedValue({ response: 1 })
  fixture.menu.setApplicationMenu.mockReset(); fixture.menu.buildFromTemplate.mockClear()
  vi.mocked(resolveInsightUpdate).mockReset()
  vi.mocked(insightUpdateFeed).mockClear()
  for (const method of [fixture.controller.bindAnalyticsAccount, fixture.controller.recordInstallRestart,
    fixture.controller.automaticCheck, fixture.controller.updateState, fixture.controller.dispose,
    fixture.controller.checkForUpdates, fixture.controller.checkCandidate, fixture.controller.download, fixture.controller.install,
    fixture.controller.fullInstaller, fixture.controller.skip]) method.mockReset()
  fixture.controller.automaticCheck.mockResolvedValue(undefined)
  fixture.window.open.mockReset(); fixture.window.open.mockResolvedValue(undefined)
  fixture.window.publish.mockReset(); fixture.window.dispose.mockReset()
})

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('Insight desktop updates', () => {
  it('passes the Electron URL adapter into signed candidate discovery', async () => {
    const service = await createInsightDesktopUpdates()
    try {
      await expect(fixture.controller.options!.coordinator.check('candidate', true))
        .rejects.toThrow('desktop update: this application has no packaged update source')
      const resolve = vi.mocked(insightUpdateFeed).mock.calls.at(-1)?.[1]
      if (resolve === undefined) throw new Error('Missing Insight candidate resolver')
      const failure = new Error('stop before metadata validation')
      vi.mocked(resolveInsightUpdate).mockRejectedValueOnce(failure)
      await expect(resolve()).rejects.toBe(failure)
      expect(resolveInsightUpdate).toHaveBeenCalledWith(expect.objectContaining({
        track: 'candidate', target: 'darwin-arm64', fetch: fetchInsightUpdate,
      }))
    } finally { service.dispose() }
  })

  it('creates one coordinator before login and reuses it through workspace binding', async () => {
    const service = await createInsightDesktopUpdates()
    expect(fixture.coordinator.instances).toHaveLength(1)
    service.beginWorkspace()
    const publish = vi.fn((state: DesktopUpdateState) => state)
    const restart = vi.fn(async () => true)
    const readAccount = () => ({ userId: 'profile-user', environment: 'test' })
    service.bindWorkspace(publish, restart, readAccount)
    expect(fixture.controller.bindAnalyticsAccount).toHaveBeenCalledWith(readAccount)
    expect(fixture.coordinator.instances).toHaveLength(1)
    expect(publish).toHaveBeenCalledWith({ phase: 'idle' })
  })

  it('reports native configuration failures as Insight discovery failures', async () => {
    const service = await createInsightDesktopUpdates()
    try {
      fixture.coordinator.instances[0]!.publish({ phase: 'error', failedOperation: 'configuration', message: 'configuration unavailable' })
      expect(fixture.controller.updateState).toHaveBeenCalledWith({
        phase: 'error', failedOperation: 'check', message: 'configuration unavailable',
      })
    } finally { service.dispose() }
  })

  it('does not hand an accepted login-era installer confirmation to workspace startup', async () => {
    const service = await createInsightDesktopUpdates()
    const response = Promise.withResolvers<{ response: number }>()
    fixture.dialog.showMessageBox.mockReturnValueOnce(response.promise)
    const prompt = fixture.coordinator.instances[0]!.beforeRestart()
    service.beginWorkspace()
    response.resolve({ response: 0 })
    await expect(prompt).resolves.toBe(false)
  })

  it('rejects installation after workspace startup begins until the workspace binds its restart guard', async () => {
    const service = await createInsightDesktopUpdates()
    service.beginWorkspace()
    await expect(fixture.coordinator.instances[0]!.beforeRestart()).rejects.toThrow(/handoff/u)
  })

  it('delegates workspace installation to the existing clean-stop guard', async () => {
    const service = await createInsightDesktopUpdates()
    service.beginWorkspace()
    const restart = vi.fn(async () => true)
    service.bindWorkspace(state => state, restart)
    await expect(fixture.coordinator.instances[0]!.beforeRestart()).resolves.toBe(true)
    expect(restart).toHaveBeenCalledOnce()
  })

  it('uses the explicit install-button approval before login without showing a second confirmation', async () => {
    const service = await createInsightDesktopUpdates()
    await expect(fixture.controller.options!.coordinator.install('1.0.11')).resolves.toEqual({ phase: 'installing', version: '1.0.11' })
    expect(fixture.dialog.showMessageBox).not.toHaveBeenCalled()
    await expect(service.coordinator.install('1.0.11')).resolves.toEqual({ phase: 'ready', version: '1.0.11' })
    expect(fixture.dialog.showMessageBox).toHaveBeenCalledOnce()
    service.dispose()
  })

  it.each([false, true])('clears explicit version approval after workspace preparation, failure=%s', async (fail) => {
    const service = await createInsightDesktopUpdates()
    service.beginWorkspace()
    const failure = new Error('shutdown failed')
    const restart = vi.fn(async (_confirmedVersion?: string) => false)
    if (fail) restart.mockRejectedValueOnce(failure)
    service.bindWorkspace(state => state, restart)
    const install = fixture.controller.options!.coordinator.install('1.0.11')
    if (fail) await expect(install).rejects.toBe(failure)
    else await expect(install).resolves.toEqual({ phase: 'ready', version: '1.0.11' })
    expect(restart).toHaveBeenCalledWith('1.0.11')
    await fixture.coordinator.instances[0]!.beforeRestart()
    expect(restart).toHaveBeenLastCalledWith(undefined)
    service.dispose()
  })

  it('forwards the update confirmation owner without selecting a workspace window', async () => {
    const service = await createInsightDesktopUpdates()
    const owner = { id: 'update-window' }
    fixture.window.confirmationWindow.mockReturnValueOnce(owner)
    expect(service.confirmationWindow()).toBe(owner)
    service.dispose()
  })

  it('retains the original Windows confirmation owner while native-frame overlay adaptation is deferred', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32', arch: 'x64' })
    const service = await createInsightDesktopUpdates()
    fixture.window.confirmationWindow.mockClear()
    expect(service.confirmationWindow()).toBeUndefined()
    expect(fixture.window.confirmationWindow).not.toHaveBeenCalled()
    service.dispose()
  })

  it('checks only stable updates automatically and disposes the pre-login service on application quit', async () => {
    const service = await createInsightDesktopUpdates()
    fixture.controller.automaticCheck.mockClear()
    service.automaticCheck()
    await vi.waitFor(() => { expect(fixture.controller.automaticCheck).toHaveBeenCalledOnce() })
    expect(fixture.controller.checkCandidate).not.toHaveBeenCalled()
    fixture.app.emit('will-quit')
    expect(fixture.coordinator.instances[0]!.dispose).toHaveBeenCalledOnce()
    expect(fixture.controller.dispose).toHaveBeenCalledOnce()
    expect(fixture.schedule.instances[0]!.dispose).toHaveBeenCalledOnce()
    expect(fixture.window.dispose).toHaveBeenCalledOnce()
  })

  it.each([true, false])('skips automatic checks and reports update entry manual=%s as unavailable in development', async (manual) => {
    fixture.app.isPackaged = false
    vi.stubEnv('INSIGHT_DESKTOP_VERSION', '1.0.9')
    const service = await createInsightDesktopUpdates()
    expect(fixture.controller.automaticCheck).not.toHaveBeenCalled()
    expect(fixture.schedule.instances[0]!.check).not.toHaveBeenCalled()

    await service.open(manual)

    expect(fixture.dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith({
      type: 'info', title: '检查更新', message: '开发模式不检查客户端更新。',
      detail: '请使用已安装的发布版本检查更新。', buttons: ['知道了'], defaultId: 0, cancelId: 0,
    })
    expect(fixture.window.open).not.toHaveBeenCalled()
    expect(fixture.controller.checkForUpdates).not.toHaveBeenCalled()
    service.dispose()
    expect(fixture.schedule.instances[0]!.dispose).toHaveBeenCalledOnce()
  })

  it('does not hide a packaged build without an update source', async () => {
    const service = await createInsightDesktopUpdates()

    await expect(fixture.controller.options!.coordinator.check('stable', true))
      .rejects.toThrow('desktop update: this application has no packaged update source')

    service.dispose()
  })

  it('does not publish a late coordinator update after disposal', async () => {
    const service = await createInsightDesktopUpdates()
    const entry = fixture.coordinator.instances[0]!
    fixture.app.emit('will-quit')
    if (!entry.disposed) entry.publish({ phase: 'available', version: '1.0.10' })
    expect(fixture.controller.updateState).not.toHaveBeenCalled()
    expect(fixture.window.publish).not.toHaveBeenCalled()
    service.dispose()
    expect(entry.dispose).toHaveBeenCalledOnce()
  })
})
