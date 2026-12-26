/** Profile, renderer and Harness transitions through the persistent account updater. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { type CenterManager } from '../src/host/center-bundle.ts'
import { CenterStore, packageKey } from '../src/host/center-state.ts'
import { CenterUpdate } from '../src/host/center-update.ts'
import { CENTER_NAME, CenterApiError, type CenterCandidate } from '../src/host/plugin-center-api.ts'

const kernel = '0.3.0-rc.2'
const homes: string[] = []
afterEach(async () => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

function artifact(version: string, id = '1', body = version): CenterCandidate {
  return {
    versionId: id, pluginVersion: version, sha256: createHash('sha256').update(body).digest('hex'),
    fileSize: Buffer.byteLength(body), dshVersion: kernel,
  }
}

const first = artifact('1.3.2')
const next = artifact('1.3.3', '2')

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'insight-center-'))
  homes.push(home)
  const store = new CenterStore(home, kernel)
  const profile = {
    enabled: true, phase: 'active', missing: false, release: first as CenterCandidate | undefined,
    recommended: first, restart: false, corrupt: '', readOnly: false,
  }
  const api = {
    recommended: vi.fn(async (_signal: AbortSignal) => profile.recommended),
    download: vi.fn(async (item: CenterCandidate, _signal: AbortSignal) => Buffer.from(item.pluginVersion)),
  }
  const manager = {
    cancelInstall: vi.fn(async () => ({ status: 'cancelled' })),
    async listBundles() {
      if (!profile.release) return []
      return [{
        installed: true, name: CENTER_NAME, availability: profile.missing ? 'missing' : 'profile',
        enabled: profile.enabled, version: profile.release.pluginVersion, source: 'file:' + store.path(profile.release),
        rows: [{ rowId: 'insight-enterprise-plugin-center', moduleName: CENTER_NAME, entryId: 'center' }],
        ...(profile.readOnly && { readOnlyReason: 'management-required' }),
      }]
    },
    async listPlugins() {
      return [{ entryId: 'center', moduleName: CENTER_NAME, enabled: true, fiberPhase: profile.phase }]
    },
    removeBundle: vi.fn(async () => {
      profile.release = undefined
      return { application: 'applied' }
    }),
    installBundle: vi.fn<CenterManager['installBundle']>(async (path, options) => {
      const target = [first, next].find(item => path === store.path(item))
      if (!target || options.expected.name !== CENTER_NAME || options.expected.version !== target.pluginVersion
        || !options.saveExact || !options.enabled) throw new Error('Unexpected installation')
      profile.release = target
      profile.missing = false
      profile.phase = profile.corrupt === target.pluginVersion ? 'failed' : 'active'
      return { application: profile.restart ? 'restart-required' : 'applied' }
    }),
  }
  profile.release = undefined
  function instance() { return new CenterUpdate(manager, api, store, () => !profile.restart) }
  async function boot() {
    const update = instance()
    update.start()
    await update.settled()
    return update
  }
  async function offer(update: CenterUpdate) {
    profile.recommended = next
    expect(update.launch('check')).toBe(true)
    const result = await update.settled()
    expect(result.phase).toBe('available')
    return result.candidateId
  }
  return { store, api, profile, manager, instance, boot, offer }
}

it('retains a 100 MiB recovery record when a larger pending archive is rejected', async () => {
  const { store } = await fixture()
  const good = { pluginVersion: first.pluginVersion, sha256: first.sha256, fileSize: 100 * 1024 * 1024 }
  await store.save({ failures: {}, good })
  const pending = { target: { ...next, fileSize: good.fileSize + 1 }, operationId: 'upgrade', restoring: false }
  await expect(store.save({ failures: {}, good, pending })).rejects.toMatchObject({ name: 'ZodError' })
  expect(await store.read()).toEqual({ failures: {}, good })
})

it('installs once for an empty account, preserves healthy versions and reinstalls on the launch after removal', async () => {
  const { profile, api, boot, manager, store } = await fixture()
  const update = await boot()
  expect(update.status).toMatchObject({ phase: 'installed', currentVersion: '1.3.2' })
  expect(await store.intact(first)).toBe(true)
  expect((await boot()).status.phase).toBe('idle')
  expect(api.recommended).toHaveBeenCalledTimes(1)
  profile.release = undefined
  update.observe()
  await update.settled()
  expect(manager.installBundle).toHaveBeenCalledTimes(1)
  expect((await boot()).status.phase).toBe('installed')
  expect(manager.installBundle).toHaveBeenCalledTimes(2)
})

it.each(['disabled', 'loading', 'pending', 'unloading', 'readOnly'])('does not repair a %s bundle', async (phase) => {
  const { profile, api, boot } = await fixture()
  profile.release = first
  profile.enabled = phase !== 'disabled'
  profile.readOnly = phase === 'readOnly'
  profile.phase = phase
  await boot()
  expect(api.recommended).not.toHaveBeenCalled()
})

it('pauses after two confirmed failures across launches even if files disappear or a new release id is assigned', async () => {
  const { profile, api, boot, manager, store } = await fixture()
  profile.release = first
  profile.missing = true
  profile.corrupt = first.pluginVersion
  expect((await boot()).status.phase).toBe('failed')
  expect((await boot()).status.phase).toBe('paused')
  profile.release = undefined
  profile.recommended = { ...first, versionId: '1724' }
  const update = await boot()
  expect(update.status.phase).toBe('paused')
  expect(api.recommended).toHaveBeenCalledTimes(3)
  expect(api.download).toHaveBeenCalledTimes(2)
  expect(manager.installBundle).toHaveBeenCalledTimes(2)
  expect(update.launch('retry')).toBe(true)
  expect((await update.settled()).phase).toBe('paused')
  profile.corrupt = ''
  expect(update.launch('retry')).toBe(true)
  expect((await update.settled()).phase).toBe('installed')
  expect((await store.read()).failures).toEqual({})
})

it('isolates pauses by account, kernel and recommendation digest', async () => {
  const { profile, boot, store, api } = await fixture()
  await store.save({ failures: { [packageKey(first)]: 2 } })
  expect((await boot()).status.phase).toBe('paused')
  const other = await fixture()
  expect((await other.boot()).status.phase).toBe('installed')
  const otherKernel = new CenterStore(homes[0]!, '0.3.0')
  expect((await otherKernel.read()).failures).toEqual({})
  profile.recommended = next
  expect((await boot()).status.currentVersion).toBe(next.pluginVersion)
  expect(api.download).toHaveBeenCalledTimes(1)
})

it('checks on demand, rejects arbitrary and stale candidate IDs, and never downgrades a healthy install', async () => {
  const { api, boot, profile, manager, offer } = await fixture()
  const update = await boot()
  expect(update.launch('apply', 'forged')).toBe(false)
  const id = await offer(update)
  profile.recommended = first
  expect(update.launch('apply', id)).toBe(true)
  expect((await update.settled()).phase).toBe('unavailable')
  expect(update.launch('apply', id)).toBe(false)
  for (const release of [artifact('1.0.0'), artifact('1.3.2', '5', 'fake')]) {
    profile.recommended = release
    update.launch('check')
    expect((await update.settled()).phase).toBe('current')
  }
  expect(api.download).toHaveBeenCalledTimes(1)
  expect(manager.removeBundle).not.toHaveBeenCalled()
})

it('pins a checked recommendation, reserves the account through HMR, and recovers the last verified package on failure', async () => {
  const { boot, profile, store, manager, offer } = await fixture()
  const update = await boot()
  const id = await offer(update)
  profile.corrupt = next.pluginVersion
  expect(update.launch('apply', id)).toBe(true)
  expect(update.launch('retry')).toBe(false)
  expect(() => update.beginBusinessChange()).toThrow()
  const result = await update.settled()
  expect(result.phase).toBe('failed')
  expect(result.message).toContain('已恢复')
  update.observe(first.pluginVersion)
  expect((await update.settled()).message).toContain('已恢复')
  expect(profile.release).toBe(first)
  expect(manager.installBundle).toHaveBeenCalledTimes(3)
  expect((await store.read()).failures[packageKey(next)]).toBe(1)
  const unlock = update.beginBusinessChange()
  expect(update.launch('check')).toBe(false)
  unlock()
  expect(update.launch('check')).toBe(true)
  await update.settled()
})

it('allows checking again when the user enables the center and opens its tab', async () => {
  const { boot, profile } = await fixture()
  profile.release = first
  profile.enabled = false
  const update = await boot()
  expect(update.status.phase).toBe('disabled')
  profile.enabled = true
  update.observe(first.pluginVersion)
  expect((await update.settled()).phase).toBe('idle')
})

it('refuses to remove a working copy without an intact rollback archive', async () => {
  const { boot, store, manager, offer } = await fixture()
  const update = await boot()
  const id = await offer(update)
  await writeFile(store.path(first), 'wrong')
  update.launch('apply', id)
  expect((await update.settled()).phase).toBe('failed')
  expect(manager.removeBundle).not.toHaveBeenCalled()
})

it('waits for the next Host to confirm a non-HMR switch without counting a failure or initiating a second install', async () => {
  const { boot, profile, store, manager } = await fixture()
  profile.restart = true
  const update = await boot()
  expect(update.status.phase).toBe('restart-required')
  expect(update.launch('retry')).toBe(false)
  expect((await store.read()).failures).toEqual({})
  expect((await boot()).status.phase).toBe('installed')
  expect((await store.read()).good).toEqual(expect.objectContaining({ pluginVersion: '1.3.2' }))
  expect(manager.installBundle).toHaveBeenCalledTimes(1)
})

it('counts a pending package only once if restart confirmation fails', async () => {
  const { boot, profile, store, manager } = await fixture()
  profile.restart = true
  await boot()
  profile.phase = 'failed'
  expect((await boot()).status.phase).toBe('failed')
  expect((await store.read()).pending).toBeUndefined()
  expect((await store.read()).failures[packageKey(first)]).toBe(1)
  expect(manager.installBundle).toHaveBeenCalledTimes(1)
})

it('uses explicit page faults as repair signals and waits for a healthy render to clear repeated faults', async () => {
  const { boot, manager, store } = await fixture()
  const update = await boot()
  update.observe(first.pluginVersion)
  await update.settled()
  const reopened = await boot()
  reopened.observe()
  expect((await reopened.settled()).phase).toBe('installed')
  reopened.observe()
  await reopened.settled()
  expect((await store.read()).failures[packageKey(first)]).toBe(1)
  const retry = await boot()
  expect(retry.status.phase).toBe('installed')
  retry.observe()
  await retry.settled()
  expect((await store.read()).failures[packageKey(first)]).toBe(2)
  const paused = await boot()
  expect(paused.status.phase).toBe('paused')
  expect(manager.installBundle).toHaveBeenCalledTimes(3)
  paused.launch('retry')
  await paused.settled()
  paused.observe(first.pluginVersion)
  await paused.settled()
  expect((await store.read()).failures).toEqual({})
})

it('preserves the profile and repair budget when recommendation or authorization is unavailable', async () => {
  const { boot, profile, api, manager, store } = await fixture()
  profile.release = first
  profile.phase = 'failed'
  api.recommended.mockRejectedValueOnce(new CenterApiError('无推荐版'))
  api.download.mockRejectedValueOnce(new CenterApiError('无权限'))
  expect((await boot()).status.message).toBe('无推荐版')
  expect((await boot()).status.message).toBe('无权限')
  expect((await store.read()).failures).toEqual({})
  expect(manager.removeBundle).not.toHaveBeenCalled()
  api.download.mockRejectedValue(new CenterApiError('校验失败', true))
  expect((await boot()).status.message).toBe('校验失败')
  expect((await boot()).status.phase).toBe('paused')
})

it('aborts an uncommitted download and drains the worker at account teardown', async () => {
  const { api, instance, manager } = await fixture()
  const started = Promise.withResolvers<undefined>()
  api.download.mockImplementation(async (_release, signal) => {
    started.resolve(undefined)
    await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    return Buffer.from(first.pluginVersion)
  })
  const update = instance()
  update.start()
  await started.promise
  await update.dispose()
  expect(manager.installBundle).not.toHaveBeenCalled()
  expect(update.launch('retry')).toBe(false)
})
