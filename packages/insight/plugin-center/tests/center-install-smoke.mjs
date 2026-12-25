// Set TSX_TSCONFIG_PATH=packages/insight/plugin-center/tsconfig.json to preserve the built runtime's package resolution.
// From the built desktop checkout run node --import tsx/esm packages/insight/plugin-center/tests/center-install-smoke.mjs.
// The real package manager operates only in a temporary account. The gateway, OSS and page-load signals are local fixtures.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import semver from 'semver'
import { boot, getDshRuntimeVersion, initProfile, readProfilePatches } from '../../../boot/app-boot/lib/index.js'
import PluginManager from '../../../boot/plugin-manager/lib/index.js'
import Hmr from '../../../boot/hmr/lib/index.js'
import Timer from '../../../boot/plugin-manager/node_modules/@deepseek-ai/cordis-plugin-timer/lib/index.js'
import { inspectCenter } from '../src/host/center-bundle.ts'
import { CenterStore } from '../src/host/center-state.ts'
import { mountCenterUpdate } from '../lib/index.js'
import { CENTER_NAME } from '../src/host/plugin-center-api.ts'
import { centerUpdatePath } from '../src/shared/center-update.ts'

const run = promisify(execFile)
const desktop = resolve(import.meta.dirname, '../../../..')
const source = process.env.CENTER_SOURCE ?? resolve(desktop, '../insight-plugin', CENTER_NAME)
const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
const kernel = getDshRuntimeVersion()
assert.equal(manifest.name, CENTER_NAME)
assert.equal(manifest.engines.dsh, kernel)
const pnpm = process.env.PNPM_ENTRY ?? join(desktop, 'apps/desktop/node_modules/pnpm/bin/pnpm.mjs')
const npm = process.env.NPM_ENTRY ?? resolve(dirname(process.execPath),
  process.platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js')
const scratch = await realpath(tmpdir())
const home = await realpath(await mkdtemp(join(scratch, 'insight-center-smoke-')))
const dir = join(home, 'profiles', 'desktop')
const yaml = join(dir, 'cordis.yml')
const installAnchor = join(home, 'package.json')
const profile = {
  name: 'desktop', home, dir, installAnchor, patchPath: join(dir, 'cordis.patch.yml'),
  cwd: home, overlayPaths: [], overlays: [], startedBundles: ['core'],
  packageManager: {
    command: process.execPath, args: [pnpm],
    env: { DSH_HOME: home, pnpm_config_offline: 'true', pnpm_config_store_dir: join(home, 'store') },
  },
}
const account = {
  getProfile: async () => ({ userId: '1001', environment: 'test', productVersion: '1.0.19', platform: process.platform }),
  getAccessToken: async () => 'fixture-token',
}
const serviceBaseUrls = {
  test: 'https://gapi-test.insight-aigc.com/insight-harness-service',
  production: 'https://gapi-dsh.idealead.com/insight-harness-service',
}
const ready = new Set()
const routes = new Map()
const operations = []
const downloads = []
const requests = []
const originalFetch = globalThis.fetch
let host, selected

async function makeRelease(version, broken = false) {
  const path = join(home, 'build-' + version)
  await mkdir(path)
  for (const name of ['src', 'ui', 'scripts', 'cordis.patch.yml', 'icon.svg', 'locale', 'README.md', 'DETAIL.md']) {
    await cp(join(source, name), join(path, name), { recursive: true })
  }
  await writeFile(join(path, 'package.json'), JSON.stringify({ ...manifest, version }))
  if (broken) {
    await writeFile(join(path, 'src/index.js'), `export const name = '${CENTER_NAME}'
export function apply() { throw new Error('Deliberate smoke-test startup failure') }
`)
  }
  const modules = Object.entries(manifest.devDependencies).map(([name, v]) =>
    join(desktop, 'node_modules/.pnpm', name + '@' + v, 'node_modules'))
  const env = {
    ...process.env, NODE_PATH: [join(source, 'node_modules'), ...modules].join(delimiter),
    npm_config_cache: join(home, 'npm-cache'),
  }
  await run(process.execPath, ['scripts/build.mjs'], { cwd: path, env })
  await run(process.execPath, [npm, 'pack', '--ignore-scripts', '--offline', '--pack-destination', home], { cwd: path, env })
  return release(version, home, broken ? '3' : '2')
}

async function release(pluginVersion, directory, versionId) {
  const bytes = await readFile(join(directory, `${CENTER_NAME}-${pluginVersion}.tgz`))
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const releaseId = versionId.repeat(32)
  const url = 'https://insight-dsh-plugin.oss-cn-shenzhen.aliyuncs.com/dsh-plugins/test/releases/'
    + [CENTER_NAME, encodeURIComponent(pluginVersion), releaseId, sha256 + '.tgz'].join('/')
  const row = {
    pluginId: CENTER_NAME, packageName: CENTER_NAME, source: 'INSIGHT', versionSource: 'AUTO',
    dshVersionSource: 'AUTO', packageFormat: 'tgz', dshVersion: kernel, isRecommended: true,
    pluginVersion, versionId, fileSize: bytes.length, sha256,
  }
  return { row, bytes, url, releaseId }
}

async function fetchFixture(url, options) {
  assert.equal(options.redirect, 'error')
  assert.equal(options.credentials, 'omit')
  const { bytes, row, url: location, releaseId } = selected
  if (url.href === location) {
    assert.equal(options.headers, undefined)
    downloads.push(row.pluginVersion)
    return new Response(bytes)
  }
  const base = 'https://gapi-test.insight-aigc.com/insight-harness-service/api/desktop/plugins/'
  assert.equal(options.headers.token, 'fixture-token')
  requests.push(options.method)
  if (options.method === 'GET') {
    assert.equal(url.href, base + CENTER_NAME + '?dshVersion=' + kernel)
    return Response.json({ code: 200, data: row })
  }
  assert.equal(options.method, 'POST')
  assert.equal(url.href, base + `versions/${row.versionId}/download?dshVersion=${kernel}`)
  return Response.json({ code: 200, data: { ...row, url: location, releaseId, downloadMode: 'public' } })
}

async function invoke(action, body, code = 200) {
  const route = routes.get(centerUpdatePath)
  assert.equal(route?.auth, 'required')
  const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
    method: body ? 'POST' : 'GET', url: centerUpdatePath + '/' + action,
    headers: { 'x-insight-center-update': '1', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
  })
  const res = { writeHead(status) { this.status = status }, end(text) { this.payload = JSON.parse(text) } }
  const caller = new AbortController()
  await route.handler(req, res, { principal: { kind: 'owner' }, signal: caller.signal })
  // Closing the initiating page must not cancel a request that the Host accepted.
  caller.abort()
  assert.equal(res.status, code, JSON.stringify(res.payload))
  assert.equal(res.payload.protocolVersion, 1)
  return res.payload
}

async function settled() {
  const deadline = AbortSignal.timeout(60_000)
  while (true) {
    const state = await invoke('status')
    if (!['checking', 'installing', 'repairing'].includes(state.phase)) return state
    await delay(30, undefined, { signal: deadline })
  }
}

async function startHost(hot = true) {
  const priorRequests = requests.length
  profile.startedBundles = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).dsh.profile.bundles
  host = await boot('dsh', yaml, readProfilePatches('dsh', profile), (ctx) => {
    ctx.provide('profileContext', profile)
    ctx.provide('appReady', { onReady(fn) { ready.add(fn); return () => ready.delete(fn) } })
    ctx.provide('webServer', {
      register(route) {
        assert(!routes.has(route.path))
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    })
    ctx.provide('insightAccount', account)
    ctx.loader.builtins.manager = PluginManager
  })
  await host.plugin(Timer)
  if (hot) await host.plugin(Hmr, { root: [], ignored: [], debounce: 0 })
  host.on('plugin-manager/operation', (event) => {
    if (event.phase === 'settled') operations.push(event)
  })
  if (process.env.DSH_TRACE) host.on('plugin-manager/install-log', entry => console.log(entry.text))
  const listeners = ready.size
  const mount = () => host.inject(['appReady', 'insightAccount', 'profileContext', 'pluginManager', 'webServer'], scope =>
    mountCenterUpdate(scope, { account: scope.insightAccount, serviceBaseUrls }))
  // A scope replaced before readiness must leave nothing that could install a second copy.
  const replaced = await mount()
  assert.equal(ready.size, listeners + 1)
  assert(routes.has(centerUpdatePath))
  await replaced.dispose()
  assert.equal(ready.size, listeners)
  assert(!routes.has(centerUpdatePath))
  assert.equal(host.get('insightCenterUpdate'), undefined)
  await mount()
  assert.equal(ready.size, listeners + 1)
  assert.equal((await invoke('status')).phase, 'idle')
  assert(host.get('insightCenterUpdate'))
  assert.equal(requests.length, priorRequests)
  for (const listener of [...ready]) listener()
  return settled()
}

async function stopHost() {
  const update = host?.get('insightCenterUpdate')
  await host?.fiber.dispose()
  host = undefined
  if (update) assert.throws(() => update.beginBusinessChange())
  assert.equal(ready.size, 0)
  assert.equal(routes.size, 0)
}

async function expectActive(status, expected, phase = 'installed') {
  const local = await inspectCenter(host.pluginManager)
  assert.equal(status.phase, phase, JSON.stringify({ status, local, operations }))
  assert.equal(local.kind, 'active')
  assert.equal(local.version, expected.row.pluginVersion)
  assert.equal(status.currentVersion, local.version)
  assert(routes.has('/insight-plugin-center'))
  await invoke('loaded', { version: local.version })
  const store = new CenterStore(home, kernel)
  const journal = await store.read()
  assert.equal(journal.good.sha256, expected.row.sha256)
  assert(await store.intact(journal.good))
  assert.equal(journal.pending, undefined)
  assert.equal(journal.probe, undefined)
}

async function applyOffer(target) {
  selected = target
  const offer = await invoke('check', {})
  assert.equal(offer.phase, 'available', JSON.stringify(offer))
  assert.equal(offer.targetVersion, target.row.pluginVersion)
  assert(offer.candidateId)
  await invoke('apply', { candidateId: offer.candidateId }, 202)
  return settled()
}

try {
  process.env.DSH_HOME = home
  process.env.DSH_PRODUCT_REQUIRED_BUNDLES = JSON.stringify(['core'])
  process.env.DSH_TELEMETRY_DISABLED = '1'
  const initial = await release(manifest.version, dirname(source), '1')
  const newer = await makeRelease(semver.inc(manifest.version, 'patch'))
  const broken = await makeRelease(semver.inc(newer.row.pluginVersion, 'patch'), true)
  const core = join(home, 'node_modules/core')
  await mkdir(core, { recursive: true })
  await writeFile(installAnchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: kernel, dependencies: { core: '1.0.0' } }))
  await writeFile(join(core, 'package.json'), JSON.stringify({ name: 'core', version: '1.0.0', dsh: { bundle: manifest.dsh.bundle } }))
  await writeFile(join(core, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: 'manager', name: 'cordis:manager' }] }]))
  initProfile(dir, ['core'])
  await writeFile(yaml, '[]\n')
  globalThis.fetch = fetchFixture
  selected = initial
  await expectActive(await startHost(), initial)
  assert.deepEqual(requests, ['GET', 'POST'])
  assert.deepEqual(downloads, [initial.row.pluginVersion])
  assert.equal(operations.filter(event => event.reason === 'install').length, 1)
  await expectActive(await applyOffer(newer), newer)
  const result = await applyOffer(broken)
  await expectActive(result, newer, 'failed')
  assert.match(result.message, /已恢复/u)
  assert.equal((await host.pluginManager.removeBundle(CENTER_NAME)).application, 'applied')
  assert.equal((await inspectCenter(host.pluginManager)).kind, 'missing')
  assert(!routes.has('/insight-plugin-center'))
  await stopHost()
  selected = newer
  await expectActive(await startHost(), newer)
  assert.deepEqual(downloads, [initial, newer, broken, newer].map(item => item.row.pluginVersion))
  console.log('DSH', kernel, 'center install, update, failed activation rollback and reinstall after restart passed:', downloads)
  assert.equal((await host.pluginManager.removeBundle(CENTER_NAME)).application, 'applied')
  await stopHost()
  const pending = await startHost(false)
  assert.equal(pending.phase, 'restart-required', JSON.stringify(pending))
  assert(!routes.has('/insight-plugin-center'))
  await stopHost()
  await expectActive(await startHost(false), newer)
  assert.equal(downloads.length, 5)
  console.log('Without HMR the pending install was committed after the Host restarted, without a second download.')
} finally {
  try { await stopHost() } finally {
    globalThis.fetch = originalFetch
    assert.equal(dirname(home), scratch)
    assert(basename(home).startsWith('insight-center-smoke-'))
    assert.equal(await realpath(home), home)
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
