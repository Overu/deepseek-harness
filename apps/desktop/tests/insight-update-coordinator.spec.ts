import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdater, UpdateInfo } from 'electron-updater'
import type { DesktopUpdateState } from '../src/ipc.ts'
import type { InsightUpdateFeed } from '../src/insight-update-coordinator.ts'

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('electron-updater', () => ({
  default: { autoUpdater: { autoDownload: true, autoInstallOnAppQuit: true } },
}))

const { InsightUpdateCoordinator } = await import('../src/insight-update-coordinator.ts')

const coordinators: InstanceType<typeof InsightUpdateCoordinator>[] = []
afterEach(() => { for (const item of coordinators.splice(0)) item.dispose() })

function fixture(version = '1.0.9') {
  const events = new EventEmitter()
  const setFeedURL = vi.fn()
  const checkForUpdates = vi.fn(async () => ({
    isUpdateAvailable: true,
    updateInfo: { version: '1.1.0-rc.2' },
  }))
  const downloadUpdate = vi.fn(async () => {
    events.emit('download-progress', { percent: 58 })
    events.emit('download-progress', { percent: 100 })
    events.emit('update-downloaded', { version: '1.1.0-rc.2' })
    return ['verified-package']
  })
  const quitAndInstall = vi.fn()
  const beforeRestart = vi.fn(async () => true)
  const states: DesktopUpdateState[] = []
  const updater = Object.assign({} as AppUpdater, {
    on: events.on.bind(events), off: events.off.bind(events), checkForUpdates, downloadUpdate, quitAndInstall, setFeedURL,
  })
  const coordinator = new InsightUpdateCoordinator(
    (state) => { states.push(state); return state },
    beforeRestart, updater, () => true, () => version,
  )
  coordinators.push(coordinator)
  return { coordinator, updater, events, states, setFeedURL, checkForUpdates, downloadUpdate, quitAndInstall,
    beforeRestart }
}

class TestUpdateProvider {
  readonly options: object
  constructor(options: object) { this.options = options }
}

function feed(id: string, allowPrerelease: boolean): InsightUpdateFeed {
  return { id, allowPrerelease, options: { provider: 'custom', updateProvider: TestUpdateProvider } }
}

function updateInfo(version: string, name = 'insight.zip', sha512 = 'signed-sha512', size = 42): UpdateInfo {
  return { version, files: [{ url: name, sha512, size }], path: name, sha512, releaseDate: '2026-10-30T00:00:00.000Z' }
}

describe('Insight update coordinator', () => {
  it('serializes a manual check for a different custom feed after the active check', async () => {
    const f = fixture()
    const stable = feed('insight-stable', false)
    const candidate = feed('insight-candidate', true)
    const stableResult = Promise.withResolvers<{ isUpdateAvailable: boolean; updateInfo: UpdateInfo }>()
    f.checkForUpdates
      .mockImplementationOnce(() => stableResult.promise)
      .mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: updateInfo('1.0.10-rc.1') })

    const automatic = f.coordinator.check(false, stable)
    await vi.waitFor(() => expect(f.setFeedURL).toHaveBeenCalledOnce())
    const manual = f.coordinator.check(true, candidate)
    expect(f.setFeedURL).toHaveBeenCalledTimes(1)
    stableResult.resolve({ isUpdateAvailable: true, updateInfo: updateInfo('1.0.10') })

    await expect(automatic).resolves.toEqual({ phase: 'available', version: '1.0.10' })
    await expect(manual).resolves.toEqual({ phase: 'available', version: '1.0.10-rc.1' })
    expect(f.setFeedURL.mock.calls.map(([options]) => options)).toEqual([stable.options, candidate.options])
    expect(f.updater).toMatchObject({ allowPrerelease: true, allowDowngrade: false })
  })

  it('does not let an automatic stable check replace an in-flight or selected candidate feed', async () => {
    const f = fixture()
    const stable = feed('insight-stable', false)
    const candidate = feed('insight-candidate', true)
    const candidateResult = Promise.withResolvers<{ isUpdateAvailable: boolean; updateInfo: UpdateInfo }>()
    f.checkForUpdates.mockImplementationOnce(() => candidateResult.promise)

    const manual = f.coordinator.check(true, candidate)
    await Promise.resolve()
    const automatic = f.coordinator.check(false, stable)
    candidateResult.resolve({ isUpdateAvailable: true, updateInfo: updateInfo('1.0.10-rc.1') })

    await expect(Promise.all([manual, automatic])).resolves.toEqual([
      { phase: 'available', version: '1.0.10-rc.1' },
      { phase: 'available', version: '1.0.10-rc.1' },
    ])
    await expect(f.coordinator.check(false, stable)).resolves.toEqual({ phase: 'available', version: '1.0.10-rc.1' })
    expect(f.setFeedURL).toHaveBeenCalledExactlyOnceWith(candidate.options)
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('does not authorize a same-version asset from a queued replacement feed', async () => {
    const f = fixture()
    const first = feed('insight-first', true)
    const replacement = feed('insight-replacement', true)
    const firstResult = Promise.withResolvers<{ isUpdateAvailable: boolean; updateInfo: UpdateInfo }>()
    const replacementResult = Promise.withResolvers<{ isUpdateAvailable: boolean; updateInfo: UpdateInfo }>()
    f.checkForUpdates
      .mockImplementationOnce(() => firstResult.promise)
      .mockImplementationOnce(() => replacementResult.promise)

    const automatic = f.coordinator.check(false, first)
    await Promise.resolve()
    const manual = f.coordinator.check(true, replacement)
    firstResult.resolve({ isUpdateAvailable: true, updateInfo: updateInfo('1.0.10-rc.1', 'first.zip', 'first-sha512') })
    await automatic
    const staleDownload = f.coordinator.download('1.0.10-rc.1')
    replacementResult.resolve({
      isUpdateAvailable: true,
      updateInfo: updateInfo('1.0.10-rc.1', 'replacement.zip', 'replacement-sha512'),
    })
    await manual

    await expect(staleDownload).rejects.toThrow(/stale/u)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
  })

  it('binds custom-feed download readiness to the checked asset identity', async () => {
    const f = fixture()
    const candidate = feed('insight-candidate', true)
    const checked = updateInfo('1.0.10-rc.1')
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: checked })
    f.downloadUpdate.mockImplementationOnce(async () => {
      f.events.emit('update-downloaded', updateInfo('1.0.10-rc.1', 'insight.zip', 'replaced-sha512'))
      return ['replaced-package']
    })
    await f.coordinator.check(true, candidate)

    await expect(f.coordinator.download('1.0.10-rc.1')).resolves.toMatchObject({ phase: 'error', failedOperation: 'download' })
    f.downloadUpdate.mockImplementationOnce(async () => {
      f.events.emit('update-downloaded', checked)
      return ['verified-package']
    })
    await expect(f.coordinator.download('1.0.10-rc.1')).resolves.toEqual({ phase: 'ready', version: '1.0.10-rc.1' })
  })

  it('dismisses only the matching idle available target and permits a later feed', async () => {
    const f = fixture()
    const candidate = feed('insight-candidate', true)
    const stable = feed('insight-stable', false)
    const pending = Promise.withResolvers<{ isUpdateAvailable: boolean; updateInfo: UpdateInfo }>()
    f.checkForUpdates.mockImplementationOnce(() => pending.promise)
    const checking = f.coordinator.check(true, candidate)
    await Promise.resolve()
    expect(() => f.coordinator.dismissAvailable('1.0.10-rc.1')).toThrow(/while checking/u)
    pending.resolve({ isUpdateAvailable: true, updateInfo: updateInfo('1.0.10-rc.1') })
    await checking

    expect(() => f.coordinator.dismissAvailable('1.0.10-rc.2')).toThrow(/does not match/u)
    expect(f.coordinator.dismissAvailable('1.0.10-rc.1')).toEqual({ phase: 'idle' })
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: false, updateInfo: updateInfo('1.0.9') })
    await expect(f.coordinator.check(false, stable)).resolves.toEqual({ phase: 'idle' })
    expect(f.setFeedURL.mock.calls.map(([options]) => options)).toEqual([candidate.options, stable.options])
  })

  it('does not publish late check completion after disposal', async () => {
    const f = fixture()
    const candidate = feed('insight-candidate', true)
    const checked = Promise.withResolvers<{ isUpdateAvailable: boolean; updateInfo: UpdateInfo }>()
    f.checkForUpdates.mockImplementation(() => checked.promise)
    const pending = f.coordinator.check(false, candidate)
    await vi.waitFor(() => expect(f.setFeedURL).toHaveBeenCalledOnce())
    f.coordinator.dispose()
    checked.resolve({ isUpdateAvailable: true, updateInfo: updateInfo('1.0.10-rc.1') })
    await pending
    expect(f.states).toEqual([])
    expect(f.setFeedURL).toHaveBeenCalledExactlyOnceWith(candidate.options)
    expect(f.events.listenerCount('download-progress')).toBe(0)
  })
  it('downloads one signed payload before a separately authorized installation', async () => {
    const f = fixture()
    const checked = updateInfo('1.0.10')
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: checked })
    f.downloadUpdate.mockImplementationOnce(async () => {
      f.events.emit('update-downloaded', checked)
      return ['verified-package']
    })
    await f.coordinator.check(true, feed('insight-stable', false))
    await expect(f.coordinator.install('1.0.10')).rejects.toThrow(/not ready/u)
    const first = f.coordinator.download('1.0.10')
    const second = f.coordinator.download('1.0.10')
    await expect(Promise.all([first, second])).resolves.toEqual([
      { phase: 'ready', version: '1.0.10' }, { phase: 'ready', version: '1.0.10' },
    ])
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    expect(f.beforeRestart).not.toHaveBeenCalled()
    expect(f.quitAndInstall).not.toHaveBeenCalled()
    await f.coordinator.install('1.0.10')
    expect(f.beforeRestart).toHaveBeenCalledOnce()
    expect(f.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true)
    expect(() => f.coordinator.dismissAvailable('1.0.10')).toThrow(/prepared update/u)
  })

  it('keeps simultaneous install confirmations bound to the prepared version', async () => {
    const f = fixture()
    const checked = updateInfo('1.0.10')
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: checked })
    f.downloadUpdate.mockImplementationOnce(async () => {
      f.events.emit('update-downloaded', checked)
      return ['verified-package']
    })
    await f.coordinator.check(true, feed('insight-stable', false))
    await f.coordinator.download('1.0.10')
    const restart = Promise.withResolvers<boolean>()
    f.beforeRestart.mockImplementationOnce(() => restart.promise)
    const first = f.coordinator.install('1.0.10')
    const second = f.coordinator.install('1.0.10')
    await expect(f.coordinator.install('1.0.11')).rejects.toThrow(/not ready/u)
    restart.resolve(true)
    await Promise.all([first, second])
    expect(f.beforeRestart).toHaveBeenCalledOnce()
    expect(f.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('rejects a confirmation from a dismissed target even when its version is selected again', async () => {
    const f = fixture()
    const source = feed('insight-stable', false)
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: updateInfo('1.0.10') })
    await f.coordinator.check(true, source)
    const revision = f.coordinator.revision
    f.coordinator.dismissAvailable('1.0.10')
    await f.coordinator.check(true, source)
    await f.coordinator.download('1.0.10', revision)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    expect(f.events.listenerCount('update-downloaded')).toBe(1)
    f.coordinator.dispose()
    expect(f.events.listenerCount('update-downloaded')).toBe(0)
  })

  it.each([
    ['a prerelease', updateInfo('1.0.10-rc.1')],
    ['missing assets', { ...updateInfo('1.0.10'), files: [] }],
  ])('reports %s from the stable provider without retaining a downloadable target', async (_reason, checked) => {
    const f = fixture()
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: checked })
    await expect(f.coordinator.check(true, feed('insight-stable', false)))
      .resolves.toMatchObject({ phase: 'error', failedOperation: 'check' })
    await expect(f.coordinator.download(checked.version)).rejects.toThrow(/no checked update/u)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
  })

})
