/** Saved profile and home patches retain Insight's pre-migration image limits through real composition. */
import { mkdtemp, mkdir, readFile, rm, writeFile, rename, symlink, lstat, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { composeEntries, loadOverlayPatches, loadOptionalPatches } from '@deepseek-ai/dsh-app-boot'
import { LocalAttachmentStore } from '@deepseek-ai/dsh-attachment-local'
import { interpolate } from '@deepseek-ai/cordis-plugin-loader'
import { afterEach, describe, expect, it } from 'vitest'
import { InsightImageConfiguration } from '../src/desktop/image-configuration.ts'

const roots: string[] = []
const basePatch = fileURLToPath(new URL('../../../bundle/base/cordis.patch.yml', import.meta.url))
const productPatch = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))
const defaults = { normalizedImageMaxPixels: 16_777_216, normalizedImageMaxBytes: 52_428_800 }

afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function fixture(profileText = '# New account\n[]\n', homeText?: string) {
  const home = await mkdtemp(join(tmpdir(), 'insight-image-config-'))
  roots.push(home)
  const profile = join(home, 'profiles', 'desktop')
  await mkdir(profile, { recursive: true })
  const profilePatch = join(profile, 'cordis.patch.yml')
  const homePatch = join(home, 'cordis.patch.yml')
  await writeFile(profilePatch, profileText)
  if (homeText !== undefined) await writeFile(homePatch, homeText)
  const configuration = new InsightImageConfiguration(home)
  const composed = () => composeEntries([
    [{ insert: [{ id: 'another-row', name: 'another-plugin' }] }],
    loadOverlayPatches('image-migration', basePatch),
    loadOverlayPatches('image-migration', productPatch),
    loadOptionalPatches('image-migration', profilePatch) ?? [],
    loadOptionalPatches('image-migration', homePatch) ?? [],
  ])
  const images = (): unknown => interpolate({}, composed().find(entry => entry.id === 'attachment-local')?.config)
  return { home, profile, profilePatch, homePatch, configuration, composed, images }
}

describe('Insight saved image configuration', () => {
  it('leaves new account patches byte-for-byte unchanged and inherits the product bundle', async () => {
    const f = await fixture()
    await f.configuration.prepare(f.profile)
    expect(await readFile(f.profilePatch, 'utf8')).toBe('# New account\n[]\n')
    await expect(readFile(f.homePatch, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(f.images()).toEqual(defaults)
  })

  it.each(['', '# Empty account patch\n'])('leaves an empty patch unchanged for the existing loader validation: %s', async (text) => {
    const f = await fixture(text, text)
    await f.configuration.prepare(f.profile)
    expect(await readFile(f.profilePatch, 'utf8')).toBe(text)
    expect(await readFile(f.homePatch, 'utf8')).toBe(text)
    expect(() => f.images()).toThrow('must be a top-level YAML array')
  })

  it('completes an unrelated saved override while retaining comments, JavaScript tags and other rows', async () => {
    const f = await fixture(`# Existing account settings
- id: attachment-local
  config:
    maxImagesPerMessage: 8 # Personal image count
    normalizedImageMaxDimension: !!js 'Number(8192)'
- id: another-row
  disabled: !!js 'false'
  config:
    keep: !!js '"original"'
`)
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual({ ...defaults, maxImagesPerMessage: 8, normalizedImageMaxDimension: 8192 })
    const text = await readFile(f.profilePatch, 'utf8')
    expect(text).toContain('# Existing account settings')
    expect(text).toContain('# Personal image count')
    expect(text.match(/!!js/gu)).toHaveLength(3)
    expect(interpolate({}, f.composed().find(entry => entry.id === 'another-row')?.config)).toEqual({ keep: 'original' })
    await f.configuration.prepare(f.profile)
    expect(await readFile(f.profilePatch, 'utf8')).toBe(text)
  })

  it.each([
    ['normalizedImageMaxPixels: 1024', { normalizedImageMaxPixels: 1024, normalizedImageMaxBytes: defaults.normalizedImageMaxBytes }],
    ['normalizedImageMaxBytes: 4096', { normalizedImageMaxPixels: defaults.normalizedImageMaxPixels, normalizedImageMaxBytes: 4096 }],
    ['normalizedImageMaxPixels: 1024\n    normalizedImageMaxBytes: 4096', { normalizedImageMaxPixels: 1024, normalizedImageMaxBytes: 4096 }],
  ])('retains explicit normalization choices: %s', async (fields, expected) => {
    const f = await fixture(`- id: attachment-local\n  config:\n    ${fields}\n`)
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual(expected)
  })

  it('also completes the higher-precedence home override without changing profile precedence', async () => {
    const f = await fixture('- id: attachment-local\n  config:\n    normalizedImageMaxPixels: 1024\n',
      '# Account-wide image count\n- id: attachment-local\n  config:\n    maxImagesPerMessage: 11\n')
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual({ ...defaults, maxImagesPerMessage: 11 })
    expect(await readFile(f.homePatch, 'utf8')).toContain('# Account-wide image count')
  })

  it('keeps explicit home normalization values above the product defaults', async () => {
    const f = await fixture(undefined,
      '- id: attachment-local\n  config:\n    normalizedImageMaxPixels: 2048\n    normalizedImageMaxBytes: 8192\n')
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual({ normalizedImageMaxPixels: 2048, normalizedImageMaxBytes: 8192 })
  })

  it('completes whole-config JavaScript expressions once while retaining explicit results', async () => {
    const f = await fixture(`- id: attachment-local
  config: !!js '({ maxImagesPerMessage: 7, normalizedImageMaxPixels: 1234 })'
`)
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual({ ...defaults, maxImagesPerMessage: 7, normalizedImageMaxPixels: 1234 })
    const text = await readFile(f.profilePatch, 'utf8')
    expect(text).toContain('!!js')
    await f.configuration.prepare(f.profile)
    expect(await readFile(f.profilePatch, 'utf8')).toBe(text)
  })

  it('preserves a dynamic normalization value and supplies the historical default when it resolves to undefined', async () => {
    const f = await fixture(`- id: attachment-local
  config:
    normalizedImageMaxPixels: !!js 'undefined'
    normalizedImageMaxBytes: !!js '2048 * 2'
`)
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual({ normalizedImageMaxPixels: defaults.normalizedImageMaxPixels, normalizedImageMaxBytes: 4096 })
    const text = await readFile(f.profilePatch, 'utf8')
    await f.configuration.prepare(f.profile)
    expect(await readFile(f.profilePatch, 'utf8')).toBe(text)
  })

  it.each([
    '- id: attachment-local\n  config: &shared\n    maxImagesPerMessage: 6\n- id: another-row\n  config: *shared\n',
    '- id: another-row\n  config: &shared\n    maxImagesPerMessage: 6\n- id: attachment-local\n  config: *shared\n',
  ])('does not add image defaults to another row sharing the original config', async (text) => {
    const f = await fixture(text)
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual({ ...defaults, maxImagesPerMessage: 6 })
    expect(f.composed().find(entry => entry.id === 'another-row')?.config).toEqual({ maxImagesPerMessage: 6 })
  })

  it.each(['null', 'undefined'])('retains default image limits when a whole config expression resolves to %s', async (value) => {
    const f = await fixture(`- id: attachment-local\n  config: !!js '${value}'\n`)
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual(defaults)
  })

  it('retains default image limits for an explicitly empty config', async () => {
    const f = await fixture('- id: attachment-local\n  config: null\n')
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual(defaults)
  })

  it('resolves aliased row identifiers without skipping the saved override', async () => {
    const f = await fixture('- id: &imageId attachment-local\n  disabled: false\n- id: *imageId\n  config: { maxImagesPerMessage: 8 }\n')
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual({ ...defaults, maxImagesPerMessage: 8 })
  })

  it('supplies an aliased dynamic default only at the attachment field use', async () => {
    const f = await fixture(`- id: another-row
  config:
    retained: &pixels !!js undefined
- id: attachment-local
  config:
    normalizedImageMaxPixels: *pixels
`)
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual(defaults)
    expect(interpolate({}, f.composed().find(entry => entry.id === 'another-row')?.config)).toEqual({ retained: undefined })
  })

  it.each([
    'normalizedImageMaxPixels: null\n    normalizedImageMaxBytes: null',
    "normalizedImageMaxPixels: !!js 'null'\n    normalizedImageMaxBytes: !!js 'null'",
  ])('retains the schema nullish defaults for saved normalization fields', async (fields) => {
    const before = await LocalAttachmentStore.Config['~standard'].validate({ normalizedImageMaxPixels: null, normalizedImageMaxBytes: null })
    expect(before.issues).toBeUndefined()
    const f = await fixture(`- id: attachment-local\n  config:\n    ${fields}\n`)
    await f.configuration.prepare(f.profile)
    expect(f.images()).toEqual(defaults)
    const after = await LocalAttachmentStore.Config['~standard'].validate(f.images())
    expect(after.issues).toBeUndefined()
    expect(after).toMatchObject({ value: defaults })
  })

  it.each(['42', "'invalid config'", '[]', 'false'])('preserves schema rejection when a config expression returns %s', async (expression) => {
    const f = await fixture(`- id: attachment-local\n  config: !!js ${JSON.stringify(expression)}\n`)
    const before = await LocalAttachmentStore.Config['~standard'].validate(f.images())
    expect(before.issues).toBeDefined()
    await f.configuration.prepare(f.profile)
    const after = await LocalAttachmentStore.Config['~standard'].validate(f.images())
    expect(after.issues).toEqual(before.issues)
  })

  it.each(['profile', 'home'] as const)('updates the %s patch symlink target while retaining the link', async (layer) => {
    const contents = '- id: attachment-local\n  config: { maxImagesPerMessage: 8 }\n'
    const f = await fixture(contents, contents)
    const patch = layer === 'profile' ? f.profilePatch : f.homePatch
    const actual = join(f.home, 'shared-image-config.yml')
    await rename(patch, actual)
    await symlink(actual, patch)
    await f.configuration.prepare(f.profile)
    expect((await lstat(patch)).isSymbolicLink()).toBe(true)
    expect(await realpath(patch)).toBe(await realpath(actual))
    expect(await readFile(actual, 'utf8')).toContain('normalizedImageMaxPixels: 16777216')
    expect(f.images()).toEqual({ ...defaults, maxImagesPerMessage: 8 })
  })

  it('does not create missing patch files or their directories', async () => {
    const f = await fixture()
    const missingHome = join(f.home, 'missing-home')
    await new InsightImageConfiguration(missingHome).prepare(join(missingHome, 'profiles', 'desktop'))
    await expect(lstat(missingHome)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('leaves malformed user patches untouched and stops preparation', async () => {
    const original = '- id: attachment-local\n  config: [\n'
    const f = await fixture(original)
    await expect(f.configuration.prepare(f.profile)).rejects.toBeInstanceOf(Error)
    expect(await readFile(f.profilePatch, 'utf8')).toBe(original)
  })
})
