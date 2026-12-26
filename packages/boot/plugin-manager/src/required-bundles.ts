/** Package identity and required bundle policy for profile management. */
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { Parser } from 'tar'
import type { ReadEntry } from 'tar/read-entry'
import { readProfileManifest } from '@deepseek-ai/dsh-app-boot'
import { dependencySpec, InvalidInstallSpecError, parseInstallSpec, type ParsedInstallSpec } from './install-spec.ts'
import { sshGitSpec } from './git-transport.ts'

/** Maximum local archive size inspected only to identify a profile-required bundle before pnpm runs. */
const PACKAGE_TARBALL_BYTES = 100 * 1024 * 1024

/** A manifest in an npm archive needs no more than this many bytes to identify its package. */
const PACKAGE_MANIFEST_BYTES = 1024 * 1024

/** Product launchers use this fixed environment input for bundles a person cannot remove. */
const PRODUCT_REQUIRED_BUNDLES_ENV = 'DSH_PRODUCT_REQUIRED_BUNDLES'

/**
 * The package an installation spec names before pnpm runs: a registry name, a local directory's manifest name, or the
 * dependency saved with this git or tarball spec or the SSH form of its Git URL, compared as the plugin list shows saved specs.
 * @param spec The installation spec.
 * @param dependencies The profile's saved dependencies.
 * @param profileDir The profile directory saved local paths are relative to.
 * @returns The package name, or `undefined` when only the installation tells it.
 */
export function specPackageName(spec: string, dependencies: Readonly<Record<string, string>>, profileDir: string): string | undefined {
  const parsed = parsedForRegistry(spec)
  if (parsed.kind === 'registry') return parsed.name
  if (parsed.kind === 'path') return packageName(parsed.path)
  const alternative = parsed.kind === 'tarball' && parsed.path !== undefined ? `file:${parsed.path}` : sshGitSpec(parsed)
  const specs = alternative === undefined ? [spec] : [spec, alternative]
  return Object.entries(dependencies).find(([dependency, saved]) => specs.includes(dependencySpec(dependency, saved, profileDir)))?.[0]
}

/** Read a bounded regular file without following links. */
async function readRegularFile(file: string, limit: number): Promise<Buffer | undefined> {
  try {
    const listed = await lstat(file)
    if (!listed.isFile() || listed.size > limit) return undefined
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const current = await handle.stat()
      if (!current.isFile() || current.size > limit) return undefined
      const bytes = Buffer.alloc(current.size)
      let offset = 0
      while (offset < bytes.length) {
        const read = await handle.read(bytes, offset, bytes.length - offset, null)
        if (read.bytesRead === 0) return undefined
        offset += read.bytesRead
      }
      return bytes
    } finally { await handle.close() }
  } catch (_error) {
    return undefined
  }
}

/** Read an npm package archive's canonical package name without extracting or executing it. */
async function tarballPackageName(file: string): Promise<string | undefined> {
  const archive = await readRegularFile(file, PACKAGE_TARBALL_BYTES)
  if (archive === undefined) return undefined
  return await new Promise((resolve) => {
    let settled = false
    let invalid = false
    let seenManifest = false
    let packageName: string | undefined
    const settle = (value: string | undefined): void => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const parser = new Parser({ strict: true, maxDecompressionRatio: 20 })
    parser.once('error', () => { settle(undefined) })
    parser.once('end', () => { settle(invalid || !seenManifest ? undefined : packageName) })
    parser.on('entry', (entry: ReadEntry) => {
      if (entry.path !== 'package/package.json') {
        entry.resume()
        return
      }
      if (seenManifest || entry.type !== 'File' || entry.size > PACKAGE_MANIFEST_BYTES) {
        invalid = true
        entry.resume()
        return
      }
      seenManifest = true
      const chunks: Buffer[] = []
      let size = 0
      entry.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > PACKAGE_MANIFEST_BYTES) invalid = true
        else chunks.push(chunk)
      })
      entry.once('end', () => {
        if (invalid) return
        try {
          const manifest: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          packageName = typeof manifest === 'object' && manifest !== null && typeof (manifest as { name?: unknown }).name === 'string'
            ? (manifest as { name: string }).name
            : undefined
          if (packageName === undefined) invalid = true
        } catch (_error) { invalid = true }
      })
      entry.resume()
    })
    void (async () => {
      for (let offset = 0; offset < archive.length; offset += 65536) {
        parser.write(archive.subarray(offset, offset + 65536))
        await new Promise<void>(resolve => setImmediate(resolve))
      }
      parser.end()
    })().catch(() => { settle(undefined) })
  })
}

/** The package name an existing profile dependency resolves to, or undefined when its local package is unreadable. */
function installedPackageName(dependency: string, profileDir: string): string | undefined {
  return packageName(join(profileDir, 'node_modules', dependency))
}

/** The explicit non-registry target of a package alias, if it has one. */
function aliasTarget(parsed: ParsedInstallSpec): string | undefined {
  if (parsed.kind !== 'registry' || parsed.range === undefined) return undefined
  if (parsed.range.startsWith('npm:')) return parsed.range.slice('npm:'.length)
  return /^[a-z][a-z0-9+.-]*:/iu.test(parsed.range) ? parsed.range : undefined
}

/** Resolve the canonical package name an installation can change before pnpm runs.
 * @param spec - Requested package specification.
 * @param dependencies - Existing profile dependencies.
 * @param profileDir - Profile installation directory.
 * @returns The canonical name, or undefined when it cannot be determined.
 */
export async function installPackageName(
  spec: string, dependencies: Readonly<Record<string, string>>, profileDir: string,
): Promise<string | undefined> {
  const parsed = parsedForRegistry(spec)
  const target = aliasTarget(parsed)
  if (target !== undefined) {
    const targetParsed = parsedForRegistry(target)
    // A parser fallback with a protocol-looking name has no canonical package identity before pnpm runs.
    if (targetParsed.kind === 'registry' && target.includes(':')) return undefined
    return await installPackageName(target, dependencies, profileDir)
  }
  if (parsed.kind === 'registry') return parsed.name
  if (parsed.kind === 'path') return packageName(parsed.path)
  if (parsed.kind === 'tarball' && parsed.path !== undefined) return await tarballPackageName(parsed.path)
  const dependency = specPackageName(spec, dependencies, profileDir)
  return dependency === undefined ? undefined : installedPackageName(dependency, profileDir)
}

/** Whether a spec requires canonical package inspection rather than trusting its outer package key.
 * @param parsed - Parsed installation specification.
 * @returns Whether inspection is required.
 */
export function needsCanonicalPackageName(parsed: ParsedInstallSpec): boolean {
  return parsed.kind !== 'registry' || aliasTarget(parsed) !== undefined
}

/** Read the product-owned required package names supplied by the launcher.
 * @returns Validated immutable package names.
 */
export function productRequiredBundles(): readonly string[] {
  const input = process.env[PRODUCT_REQUIRED_BUNDLES_ENV]
  if (input === undefined) return Object.freeze([])
  let values: unknown
  try { values = JSON.parse(input) }
  catch (_error) { throw new Error(`${PRODUCT_REQUIRED_BUNDLES_ENV} must be a JSON array of npm package names`) }
  if (!Array.isArray(values)) throw new Error(`${PRODUCT_REQUIRED_BUNDLES_ENV} must be a JSON array of npm package names`)
  const names: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string' || value.trim() !== value) {
      throw new Error(`${PRODUCT_REQUIRED_BUNDLES_ENV} must contain npm package names without whitespace`)
    }
    let parsed: ParsedInstallSpec
    try { parsed = parseInstallSpec(value) }
    catch (_error) { throw new Error(`${PRODUCT_REQUIRED_BUNDLES_ENV} must contain npm package names`) }
    if (parsed.kind !== 'registry' || parsed.range !== undefined || parsed.name !== value || seen.has(value)) {
      throw new Error(`${PRODUCT_REQUIRED_BUNDLES_ENV} must contain each npm package name once`)
    }
    seen.add(value)
    names.push(value)
  }
  return Object.freeze(names)
}

/** The package name a local directory declares, or `undefined` without a readable manifest. */
function packageName(dir: string): string | undefined {
  try {
    return readProfileManifest('dsh', dir).name
  } catch (_error) {
    // pnpm reports the unreadable directory itself.
    return undefined
  }
}

/** Parse a spec for registry selection, retaining refused forms for diagnostics.
 * @param spec - Installation specification.
 * @returns The parsed or fallback registry form.
 */
export function parsedForRegistry(spec: string): ParsedInstallSpec {
  try {
    return parseInstallSpec(spec)
  } catch (error) {
    /* v8 ignore next -- parseInstallSpec throws nothing but its own refusal */
    if (!(error instanceof InvalidInstallSpecError)) throw error
    return { kind: 'registry', spec, name: spec }
  }
}
