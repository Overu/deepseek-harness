import { mkdtemp, readdir, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publish, resolveSite } from '../src/host/site.ts'

let directory: string
const signal = new AbortController().signal
const messages = [{ role: 'user', text: 'test text' }] as const
const config = { version: 1, dataPath: 'sessions/v1/' }
const headers = () => ({ date: new Date().toUTCString() })

function local() {
  const site = resolveSite({ serviceEnvironment: 'test', directory, siteBaseUrl: 'http://127.0.0.1:4173/demo/' })
  if (site?.kind !== 'directory') throw new Error('Missing test publisher')
  return site
}

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'share-test-')))
})

afterEach(async () => {
  await rm(directory, { recursive: true })
})

describe('directory publisher', () => {
  it('never falls back from production, missing environment or unsafe deployment settings', () => {
    expect(resolveSite({ serviceEnvironment: 'production', siteBaseUrl: '' })).toBeUndefined()
    expect(resolveSite({ serviceEnvironment: 'test', localOnly: true })).toMatchObject({ kind: 'directory' })
    expect(() => resolveSite({ serviceEnvironment: 'production', localOnly: true })).toThrow()
    expect(() => resolveSite({})).toThrow()
    expect(() => resolveSite({ serviceEnvironment: 'local' })).toThrow()
    expect(() => resolveSite({ serviceEnvironment: 'test', expectedDataPath: '../secrets/' })).toThrow()
    expect(() => resolveSite({ serviceEnvironment: 'test', siteBaseUrl: 'http://example.test/' })).toThrow()
  })

  it('verifies the exact bytes over HTTP, with no key or plaintext sent to the site', async () => {
    const paths: string[] = []
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      expect(init.redirect).toBe('error')
      expect(url.hash + url.search).toBe('')
      paths.push(url.pathname)
      if (url.pathname === '/demo/share-config.json') return Response.json(config, { headers: headers() })
      const file = await readFile(join(directory, url.pathname.split('/').at(-1)!))
      expect(file.includes('test text')).toBe(false)
      return new Response(file)
    })
    const url = new URL(await publish(local(), messages, signal))
    const [, version, issued, id, key] = url.hash.split('/')
    if (!id || !key) throw new Error('Missing snapshot ID or key')
    expect(paths).toEqual(['/demo/share-config.json', '/demo/sessions/v1/' + id + '.bin'])
    expect(url.pathname).toBe('/demo/')
    const bytes = await readFile(join(directory, id + '.bin'))
    const secret = await crypto.subtle.importKey('raw', Buffer.from(key, 'base64url'), 'AES-GCM', false, ['decrypt'])
    const plaintext = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: bytes.subarray(1, 13), additionalData: Buffer.from([version, issued, id].join('/')),
    }, secret, bytes.subarray(13))
    expect(JSON.parse(Buffer.from(plaintext).toString())).toEqual({ version: 1, messages })
    expect(await readdir(directory)).toEqual([id + '.bin'])
  })

  it('does not write if the site disagrees on the path or returns a stale response', async () => {
    for (const response of [
      Response.json({ ...config, dataPath: 'elsewhere/' }, { headers: headers() }),
      Response.json(config, { headers: { ...headers(), age: '60' } }),
      Response.json(config),
    ]) {
      vi.stubGlobal('fetch', async () => response)
      await expect(publish(local(), messages, signal)).rejects.toMatchObject({ reason: 'site_unavailable' })
    }
    expect(await readdir(directory)).toEqual([])
  })

  it('does not release a link for a fallback HTML page or a symlink destination', async () => {
    vi.stubGlobal('fetch', async (url: URL) => url.pathname.endsWith('.json')
      ? Response.json(config, { headers: headers() }) : new Response('<html></html>'))
    const link = join(directory, 'link')
    await symlink(directory, link, 'dir')
    await expect(publish({ ...local(), directory: link }, messages, signal)).rejects.toMatchObject({ reason: 'write_failed' })
    expect(await readdir(directory)).toEqual(['link'])
    await expect(publish(local(), messages, signal)).rejects.toMatchObject({ reason: 'unverified' })
  })

  it('rejects oversize exports before contacting the site', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    await expect(publish(local(), Array(10_001).fill(messages[0]), signal)).rejects.toMatchObject({ reason: 'too_large' })
    await expect(publish(local(), [{ role: 'user', text: 'a'.repeat(8 * 1024 * 1024) }], signal))
      .rejects.toMatchObject({ reason: 'too_large' })
    expect(fetch).not.toHaveBeenCalled()
  })
})
