/** Upgrade the profile selection of Computer Use to its built-in settings row. */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMap, isScalar, isSeq, parseDocument, type Document, type YAMLSeq } from 'yaml'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { isJsExpr } from '@deepseek-ai/cordis-plugin-loader'
import type { ProfileManifest } from './profile.ts'

const retired = '@deepseek-ai/dsh-cua-bundle'
const web = '@deepseek-ai/dsh-web-app'

function replaceFile(path: string, contents: string): void {
  const target = existsSync(path) ? realpathSync(path) : path
  const temporary = target + '.' + randomUUID()
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode: existsSync(target) ? statSync(target).mode : 0o600 })
    renameSync(temporary, target)
  } finally {
    rmSync(temporary, { force: true })
  }
}

const yamlOptions = { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }] }

function sequence(text: string, path: string): { document: Document; rows: YAMLSeq } {
  const document = parseDocument(text, yamlOptions)
  if (document.errors[0]) throw document.errors[0]
  if (!isSeq(document.contents)) {
    throw /* plain-error: invalid local profile patch at startup. */ new Error(`Expected a patch list in ${path}`)
  }
  return { document, rows: document.contents }
}

/**
 * Preserve an enabled installation before removing its old package reference. A custom profile without
 * the Web composition receives the native rows in its own patch. Retried loads recognize those rows.
 * @param dir Profile directory.
 * @param manifest Current profile manifest.
 * @param webDirectory Resolve the installed Web composition for a custom profile.
 * @returns Manifest after any required migration.
 */
export function migrateCuaBundle(dir: string, manifest: ProfileManifest, webDirectory: () => string): ProfileManifest {
  const bundles = manifest.dsh?.profile?.bundles ?? []
  const selected = bundles.includes(retired)
  if (!selected && !Object.hasOwn(manifest.dependencies ?? {}, retired)) return manifest
  if (selected) {
    const path = join(dir, 'cordis.patch.yml')
    const { document, rows } = sequence(existsSync(path) ? readFileSync(path, 'utf8') : '[]', path)
    rows.flow = false
    const hasRows = rows.items.some((item) => {
      const insert = isMap(item) && item.get('insert')
      return isSeq(insert) && insert.items.some(row => isMap(row) && row.get('id') === 'cua-runtime')
    })
    if (!bundles.includes(web) && !hasRows) {
      const source = join(webDirectory(), 'cua.patch.yml')
      rows.items.unshift(...sequence(readFileSync(source, 'utf8'), source).rows.items)
    }
    const overrides = rows.items.findLast(item => isMap(item) && item.get('id') === 'ui-cua'
      && (!item.has('name') || item.get('name') === '@deepseek-ai/dsh-cua') && item.has('config'))
    if (isMap(overrides)) {
      const config = overrides.get('config', true)
      if (isMap(config)) {
        if (config.get('enabled') == null) config.set('enabled', true)
      } else if (isScalar(config) && config.value === null) {
        overrides.set('config', document.createNode({ enabled: true }))
      } else if (isScalar(config) && config.tag === 'tag:yaml.org,2002:js' && typeof config.value === 'string') {
        // A retry after the patch write must not wrap the expression again.
        const marker = '/* dsh cua enabled v1 */ '
        if (!config.value.startsWith(marker)) {
          config.value = marker + withDefault(config.value, 'true')
        }
      } else {
        throw /* plain-error: invalid local profile setting at startup. */ new Error(`Cannot migrate ui-cua.config in ${path}: expected a mapping`)
      }
    } else {
      rows.add(document.createNode({ id: 'ui-cua', name: '@deepseek-ai/dsh-cua', config: { enabled: true } }))
    }
    replaceFile(path, String(document))
  }
  const next = { ...manifest }
  if (selected) next.dsh = { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles: bundles.filter(name => name !== retired) } }
  if (manifest.dependencies && Object.hasOwn(manifest.dependencies, retired)) {
    next.dependencies = Object.fromEntries(Object.entries(manifest.dependencies).filter(([name]) => name !== retired))
  }
  replaceFile(join(dir, 'package.json'), JSON.stringify(next, undefined, 2) + '\n')
  return next
}

function withDefault(source: string, fallback: string): string {
  return `((value, inherit) => value == null || (typeof value === 'object' && !Array.isArray(value)) ? { ...value, enabled: value?.enabled ?? inherit() } : value)((\n${source}\n), () => (\n${fallback}\n))`
}

function cuaOverride(patches: PatchOptions[]) {
  return patches.findLast(row => row.id === 'ui-cua' && !row.insert && (!row.name || row.name === '@deepseek-ai/dsh-cua')
    && Object.hasOwn(row, 'config'))
}

/**
 * Keep the profile's Computer Use selection when a shared preferences row omits the switch.
 * @param profile - Profile patch before the home layer.
 * @param home - Unmodified home patch.
 * @returns Home rows for composition, with expressions left for Loader evaluation.
 */
export function resolveCuaHome(profile: PatchOptions[], home: PatchOptions[]): PatchOptions[] {
  const row = cuaOverride(home)
  if (!row) return home
  const account: unknown = row.config
  if (account != null && (typeof account !== 'object' || Array.isArray(account) || Reflect.get(account, 'enabled') != null)) return home
  const local: unknown = cuaOverride(profile)?.config
  if (!local || typeof local !== 'object') return home
  const enabled: unknown = isJsExpr(local) ? { __jsExpr: `(\n${local.__jsExpr}\n)?.enabled` } : Reflect.get(local, 'enabled')
  if (typeof enabled !== 'boolean' && !isJsExpr(enabled)) return home
  const config = isJsExpr(account)
    ? { __jsExpr: withDefault(account.__jsExpr, isJsExpr(enabled) ? enabled.__jsExpr : String(enabled)) }
    : { ...account, enabled }
  return home.map(item => item === row ? { ...row, config } : item)
}
