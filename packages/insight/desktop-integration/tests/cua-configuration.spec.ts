/** Desktop upgrades preserve the effective Computer Use settings across both saved layers. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { interpolate } from '@deepseek-ai/cordis-plugin-loader'
import { composeEntries, loadProfileDirectory, readProfilePatches } from '@deepseek-ai/dsh-app-boot'
import { afterEach, describe, expect, it } from 'vitest'
import { InsightProfilePreparation } from '../src/desktop/profile-preparation.ts'

const roots: string[] = []
const web = '@deepseek-ai/dsh-web-app'
const retired = '@deepseek-ai/dsh-cua-bundle'
const patch = 'cordis.patch.yml'
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function fixture(local: string, account?: string, selected = true) {
  const home = await mkdtemp(join(tmpdir(), 'insight-cua-'))
  roots.push(home)
  const dir = join(home, 'profiles', 'desktop')
  await mkdir(dir, { recursive: true })
  const manifest = { dependencies: { [retired]: 'old' }, dsh: { profile: { bundles: selected ? [web, retired] : [web] } } }
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest))
  await writeFile(join(dir, patch), local)
  if (account !== undefined) await writeFile(join(home, patch), account)
  const load = (folder: string) => {
    const installAnchor = join(folder, 'package.json')
    const profile = loadProfileDirectory('test', folder, installAnchor)
    const entries = composeEntries([
      [{ insert: [{ id: 'other', name: 'other' }] }],
      readProfilePatches('test', {
        name: profile.name, startedBundles: [web], dir: folder, patchPath: profile.patchPath, installAnchor,
        cwd: home, home, overlayPaths: [], telemetryDisabledEnv: undefined,
      }, profile),
    ])
    return (id = 'ui-cua', scope: object = {}): unknown => interpolate(scope, entries.find(entry => entry.id === id)?.config)
  }
  const launch = async () => {
    const preparation = new InsightProfilePreparation(home)
    await preparation.beforeInitialize(dir)
    await preparation.prepare(dir)
    return load(dir)
  }
  return { dir, home, launch, load }
}

describe('Insight Computer Use migration', () => {
  it('inherits each profile selection without writing the shared Home override', async () => {
    const original = '- id: ui-cua\n  config: {blockPreview: true} # account\n'
    const f = await fixture('[]', original)
    const read = await f.launch()
    expect(read()).toEqual({ enabled: true, blockPreview: true })
    for (const selected of [false, true]) {
      const other = join(f.home, 'profiles', selected ? 'web' : 'custom')
      await mkdir(other)
      await writeFile(join(other, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: selected ? [web, retired] : [web] } } }))
      expect(f.load(other)()).toEqual(selected ? { enabled: true, blockPreview: true } : { blockPreview: true })
    }
    expect(await readFile(join(f.home, patch), 'utf8')).toBe(original)
    expect(JSON.parse(await readFile(join(f.dir, '.insight-cua-profile-backup.json'), 'utf8'))).toMatchObject({
      patch: '[]',
    })
    await writeFile(join(f.home, patch), '- id: ui-cua\n  config: {enabled: false}\n')
    expect((await f.launch())()).toEqual({ enabled: false })
  })

  it('retries a partial upgrade without wrapping expressions again or replacing the first backup', async () => {
    const f = await fixture('- id: ui-cua\n  config: !!js "options"\n', '- id: ui-cua\n  config: !!js "account"\n')
    const manifestPath = join(f.dir, 'package.json')
    const manifest = await readFile(manifestPath)
    const snapshot = () => Promise.all([join(f.dir, patch), join(f.home, patch), join(f.dir, '.insight-cua-profile-backup.json')]
      .map(path => readFile(path, 'utf8')))
    await f.launch()
    const first = await snapshot()
    await writeFile(manifestPath, manifest)
    const read = await f.launch()
    expect(await snapshot()).toEqual(first)
    expect(read('ui-cua', { options: { enabled: false }, account: { blockPreview: true } }))
      .toEqual({ enabled: false, blockPreview: true })
  })

  it('stops before touching either layer if the backup cannot be trusted', async () => {
    const local = '- id: other\n  config: &shared {}\n- id: ui-cua\n  config: *shared\n'
    const account = '- id: ui-cua\n  config: {blockPreview: true}\n'
    const f = await fixture(local, account)
    await writeFile(join(f.dir, '.insight-cua-profile-backup.json'), '{}')
    await expect(f.launch()).rejects.toMatchObject({ code: 'INSIGHT_PROFILE_BACKUP_INVALID' })
    expect(await readFile(join(f.dir, patch), 'utf8')).toBe(local)
    expect(await readFile(join(f.home, patch), 'utf8')).toBe(account)
  })

  it.each([true, false])('honors an explicit Home choice and leaves an unselected installation alone (%s)', async (selected) => {
    const account = selected ? '- id: ui-cua\n  config: {enabled: false}\n' : '- id: ui-cua\n  config: {blockPreview: true}\n'
    const f = await fixture('[]', account, selected)
    expect((await f.launch())()).toEqual(selected ? { enabled: false } : { blockPreview: true })
    expect(await readFile(join(f.home, patch), 'utf8')).toBe(account)
  })

  it.each(['profile', 'home'])('evaluates the %s expression only at load and keeps explicit false', async (layer) => {
    const expression = '- id: ui-cua\n  config: !!js "options"\n'
    const f = layer === 'profile' ? await fixture(expression) : await fixture('[]', expression)
    const read = await f.launch()
    expect(read('ui-cua', { options: { blockPreview: true } })).toEqual({ enabled: true, blockPreview: true })
    expect(read('ui-cua', { options: { enabled: false } })).toEqual({ enabled: false })
    expect(read('ui-cua', { options: null })).toEqual({ enabled: true })
    expect(read('ui-cua', { options: { enabled: undefined } })).toEqual({ enabled: true })
    expect((await f.launch())('ui-cua', { options: {} })).toEqual({ enabled: true })
  })

  it('leaves a disabled profile off under a Home override without an enable switch', async () => {
    const f = await fixture('- id: ui-cua\n  config: {enabled: false}\n', '- id: ui-cua\n  config: {blockPreview: true}\n')
    expect((await f.launch())()).toEqual({ enabled: false, blockPreview: true })
  })

  it.each(['!!js "({enabled: choice})"', '{enabled: !!js choice}'])('inherits a deferred switch under Home (%s)', async (config) => {
    const f = await fixture(`- id: ui-cua\n  config: ${config}\n`, '- id: ui-cua\n  config: {blockPreview: true}\n')
    const read = await f.launch()
    for (const choice of [true, false]) {
      expect(read('ui-cua', { choice })).toEqual({ enabled: choice, blockPreview: true })
    }
  })

  it('keeps an override that identifies the target row through aliases', async () => {
    const f = await fixture(`- id: &row ui-cua
  name: &plugin '@deepseek-ai/dsh-cua'
- id: *row
  name: *plugin
  config: {blockPreview: true}
`)
    expect((await f.launch())()).toEqual({ enabled: true, blockPreview: true })
  })

  it('treats empty configurations as defaults', async () => {
    const empty = '- id: ui-cua\n  config: null\n'
    for (const f of [await fixture(empty), await fixture('[]', empty)]) {
      expect((await f.launch())()).toEqual({ enabled: true })
    }
  })

  it.each(['ui-cua', 'other'])('isolates the shared map anchored on %s', async (owner) => {
    const second = owner === 'other' ? 'ui-cua' : 'other'
    const f = await fixture(`- id: ${owner}\n  config: &settings {}\n- id: ${second}\n  config: *settings\n`)
    const read = await f.launch()
    expect(read()).toEqual({ enabled: true })
    expect(read('other')).toEqual({})
  })
})
