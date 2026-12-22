/** Resolve a trusted publication target, encrypt each snapshot and verify its public URL. */
import { randomBytes } from 'node:crypto'
import { link, lstat, open, realpath, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import test from '../config/test.json'
import production from '../config/production.json'
import { putSnapshot, type OssAuthority } from './oss.ts'
import { readBytes } from './read-bytes.ts'
import type { ShareMessage } from './transcript.ts'
import { ShareFailure } from './failure.ts'

/** Trusted host settings, never accepted from a share request. */
export interface Config {
  serviceEnvironment?: string
  siteBaseUrl?: string
  /** Public directory in the data bucket. An empty string uses the viewer directory. */
  dataBaseUrl?: string
  expectedDataPath?: string
  directory?: string
  /** Explicit offline test mode. No network upload or automatic fallback. */
  localOnly?: boolean
  requestTimeoutMs?: number
  ticketLifetimeMs?: number
}

function httpsDirectory(value: string) {
  if (typeof value !== 'string' || !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\/(?:[a-zA-Z0-9_-]+\/)*$/u.test(value)) {
    throw new ShareFailure('invalid')
  }
  return new URL(value)
}

/** Select a destination without falling back between production and test.
 * @param config - Host deployment overrides for the selected preset.
 * @returns A resolved destination, or undefined when production has no deployment yet.
 */
export function resolveSite(config: Config) {
  const env = config.serviceEnvironment
  if (env !== 'test' && env !== 'production') throw new ShareFailure('unavailable')
  const preset = env === 'production' ? production : test
  const { expectedDataPath, requestTimeoutMs, ticketLifetimeMs } = { ...preset, ...config }
  const siteBaseUrl = config.siteBaseUrl ?? (config.localOnly ? 'http://127.0.0.1:4173/' : preset.siteBaseUrl)
  if (!/^(?:[a-zA-Z0-9_-]+\/)+$/u.test(expectedDataPath)
    || ![requestTimeoutMs, ticketLifetimeMs].every(ms => Number.isSafeInteger(ms) && ms > 0 && ms <= 3_600_000)) {
    throw new ShareFailure('invalid')
  }
  const common = { expectedDataPath, requestTimeoutMs, ticketLifetimeMs }
  if (config.localOnly && env !== 'test') throw new ShareFailure('invalid')
  if (siteBaseUrl === '' && env === 'production') return undefined
  const loopback = env === 'test' && /^http:\/\/127\.0\.0\.1(?::\d+)?\/(?:[a-zA-Z0-9_-]+\/)*$/u.test(siteBaseUrl)
  const base = loopback ? new URL(siteBaseUrl) : httpsDirectory(siteBaseUrl)
  if (config.localOnly || config.directory !== undefined) {
    if (!loopback || config.dataBaseUrl !== undefined) throw new ShareFailure('invalid')
    const temp = process.platform === 'win32' ? tmpdir() : '/tmp'
    const directory = config.directory ?? join(temp, 'insight-share', 'site-root', base.pathname, expectedDataPath)
    if (!isAbsolute(directory)) throw new ShareFailure('invalid')
    return { ...common, base, dataBase: base, kind: 'directory' as const, directory: resolve(directory) }
  }
  const dataBaseUrl = config.dataBaseUrl ?? preset.dataBaseUrl
  const dataBase = dataBaseUrl === '' ? base : httpsDirectory(dataBaseUrl)
  const prefix = dataBase.pathname.slice(1) + expectedDataPath
  if (prefix.length + 26 > 1023) throw new ShareFailure('invalid')
  return { ...common, base, dataBase, kind: 'oss', serviceEnvironment: env, prefix } as const
}

type Site = NonNullable<ReturnType<typeof resolveSite>>

async function get(url: URL, maxBytes: number, signal: AbortSignal, viewerOrigin?: string) {
  const response = await fetch(url, {
    signal, redirect: 'error', cache: 'no-store', credentials: 'omit',
    headers: viewerOrigin ? { origin: viewerOrigin } : {},
  })
  return { bytes: await readBytes(response, maxBytes), headers: response.headers }
}

async function issuance(site: Site, signal: AbortSignal): Promise<number> {
  try {
    if (site.kind === 'oss') {
      // An OSS directory marker can return HTTP 200 without serving a page.
      const page = await get(site.base, 65_536, signal)
      if (!page.bytes.length || page.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'text/html'
        || /^attachment\b/iu.test(page.headers.get('content-disposition') ?? '')
        || page.headers.get('x-oss-force-download') === 'true') throw new ShareFailure('site_unavailable')
    }
    const { bytes, headers } = await get(new URL('share-config.json', site.base), 4096, signal)
    const config: unknown = JSON.parse(bytes.toString('utf8'))
    const date = Date.parse(headers.get('date') ?? '')
    if (!config || typeof config !== 'object' || !('version' in config) || !('dataPath' in config)
      || config.version !== 1 || config.dataPath !== site.expectedDataPath
      || ('dataBaseUrl' in config ? config.dataBaseUrl : site.base.href) !== site.dataBase.href
      || !Number.isFinite(date) || Math.abs(date - Date.now()) > 60_000 || Number(headers.get('age')) !== 0) {
      throw new ShareFailure('site_unavailable')
    }
    return Math.floor(date / 1000)
  } catch (cause) {
    throw new ShareFailure('site_unavailable', { cause })
  }
}

async function writeOnce(directory: string, filename: string, bytes: Buffer, signal: AbortSignal) {
  // The test site owns directory creation. Only the OS alias /tmp may be a symlink.
  const path = directory.startsWith('/tmp/') ? resolve(await realpath('/tmp'), directory.slice(5)) : directory
  const stat = await lstat(path)
  if (!stat.isDirectory() || await realpath(path) !== path
    || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0))) {
    throw new ShareFailure('write_failed')
  }
  const temporary = join(path, '.' + randomBytes(16).toString('hex') + '.tmp')
  const file = await open(temporary, 'wx', 0o600)
  try {
    try {
      await file.writeFile(bytes, { signal })
    } finally {
      await file.close()
    }
    signal.throwIfAborted()
    await link(temporary, join(path, filename))
  } finally {
    await unlink(temporary)
  }
}

/** Encrypt a frozen export and release its key only after exact HTTP readback.
 * @param site - Validated viewer and write target.
 * @param messages - Visible messages, in chat order.
 * @param signal - Request and plugin lifetime.
 * @param authority - Desktop account access, required for OSS.
 * @returns A viewer URL containing the key in its fragment.
 */
export async function publish(site: Site, messages: readonly ShareMessage[], signal: AbortSignal,
  authority?: OssAuthority): Promise<string> {
  if (messages.length > 10_000) throw new ShareFailure('too_large')
  const body = Buffer.from(JSON.stringify({ version: 1, messages }))
  if (body.length > 8 * 1024 * 1024) throw new ShareFailure('too_large')
  const issued = await issuance(site, signal)
  const id = randomBytes(16).toString('base64url')
  const aad = `v1/${issued}/${id}`
  const raw = randomBytes(32)
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
  const iv = randomBytes(12)
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: Buffer.from(aad) }, key, body)
  const bytes = Buffer.concat([Buffer.from([1]), iv, new Uint8Array(ciphertext)])
  const filename = id + '.bin'
  signal.throwIfAborted()
  if (site.kind === 'oss') {
    if (!authority) throw new ShareFailure('forbidden')
    await putSnapshot(site, filename, bytes, authority, signal)
  } else {
    try {
      await writeOnce(site.directory, filename, bytes, signal)
    } catch (cause) {
      throw new ShareFailure('write_failed', { cause })
    }
  }
  try {
    const origin = site.dataBase.origin === site.base.origin ? undefined : site.base.origin
    const check = await get(new URL(site.expectedDataPath + filename, site.dataBase), bytes.length, signal, origin)
    const allowed = check.headers.get('access-control-allow-origin')
    if (origin && allowed !== origin && allowed !== '*') throw new ShareFailure('cors_denied')
    if (!check.bytes.equals(bytes)) throw new ShareFailure('unverified')
  } catch (cause) {
    if (cause instanceof ShareFailure && cause.reason === 'cors_denied') throw cause
    throw new ShareFailure('unverified', { cause })
  }
  signal.throwIfAborted()
  return site.base.href + '#/' + aad + '/' + raw.toString('base64url')
}
