import { zipSync, strToU8 } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShareFailure } from '../src/host/failure.ts'
import { publish, resolveSite } from '../src/host/site.ts'
import { authority, config, testSite, filenameOf, grant, pageResponse, production, site, transport, uploadFixture } from './oss-fixture.ts'

const signal = new AbortController().signal
const archive = zipSync({ 'session.v4.jsonl': strToU8('confidential test text') }, { level: 0 })

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('STS publication', () => {
  it('derives the object prefix from the viewer and rejects incomplete or mixed destinations', () => {
    expect(site).toMatchObject({ kind: 'oss', prefix: 'share/sessions/v1/' })
    expect(resolveSite({ ...production, siteBaseUrl: 'https://example.com/' })).toMatchObject({ prefix: 'sessions/v1/' })
    for (const config of [
      { ...production, siteBaseUrl: 'https://user@example.com/' },
      { ...production, siteBaseUrl: 'http://example.com/' },
      { ...production, siteBaseUrl: 'https://example.com/../' },
      { ...production, siteBaseUrl: 'https://example.com/?target=/' },
      { ...production, directory: '/tmp' },
      { ...production, dataBaseUrl: 'http://data.example.com/' },
      { ...production, dataBaseUrl: 'https://data.example.com/../' },
      { ...production, dataBaseUrl: 'https://data.example.com/?token=abc' },
      { ...production, dataBaseUrl: 'https://user@data.example.com/' },
      { serviceEnvironment: 'test', localOnly: true, dataBaseUrl: 'https://data.example.com/' },
    ]) expect(() => resolveSite(config)).toThrow(ShareFailure)
  })

  it('uses the test gateway, one grant per filename and the current login token only for STS', async () => {
    expect(testSite).toMatchObject({ kind: 'oss', serviceEnvironment: 'test', prefix: 'share/sessions/v1/' })
    const ids = new Set<string>()
    for (const token of ['account-one', 'account-two']) {
      const { fetch, objects } = uploadFixture(testSite)
      const link = new URL(await publish(testSite, archive, signal, { ...authority, async getAccessToken() { return token } }))
      expect(fetch).toHaveBeenCalledTimes(5)
      const [, , sts, put, readback] = fetch.mock.calls
      const id = link.hash.split('/')[3]!
      expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/u)
      ids.add(id)
      const fileName = id + '.zip'
      const path = '/share/sessions/v1/' + fileName
      expect(sts![0]).toBe('https://gapi-test.insight-aigc.com/game-ai-editor-center/upload/sts/token')
      expect(sts![1]).toMatchObject({ method: 'POST', headers: { token, 'content-type': 'application/json' } })
      expect(sts![1]?.body).toBe(JSON.stringify({ libraryId: '1002', type: 1, fileType: 'file', fileName }))
      const signed = new URL(new Request(put![0]).url)
      expect(signed.origin).toBe('https://desktop-dsh-website.oss-cn-guangzhou.aliyuncs.com')
      expect(signed.pathname).toBe(path)
      expect(signed.searchParams.get('x-oss-security-token')).toBe('test-sts')
      expect(put![1]).toMatchObject({ method: 'PUT', headers: {
        'x-oss-forbid-overwrite': 'true', 'content-type': 'application/octet-stream',
      } })
      expect(link.href.split('#')[0]).toBe(testSite.base.href)
      expect(new Request(readback![0]).url).toBe(testSite.dataBase.origin + path)
      expect(new Headers(readback![1]?.headers).get('origin')).toBe(link.origin)
      expect(objects.get(path)?.includes('confidential test text')).toBe(false)
      for (const [url, init] of fetch.mock.calls) {
        if (init?.method !== 'POST') expect(new Headers(init?.headers).has('token')).toBe(false)
        expect(new Request(url).url).not.toContain('test-secret')
      }
    }
    expect(ids.size).toBe(2)
  })

  it.each([undefined, 'https://other.example.com/share/'])('rejects a viewer pointing at %s before uploading', async (dataBaseUrl) => {
    const fetch = transport(dataBaseUrl)
    await expect(publish(testSite, archive, signal, authority)).rejects.toMatchObject({ reason: 'site_unavailable' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each(['', 'https://another.example.com'])('withholds links when CORS allows only "%s"', async (origin) => {
    uploadFixture(testSite, origin)
    await expect(publish(testSite, archive, signal, authority)).rejects.toMatchObject({ reason: 'cors_denied' })
  })

  it.each([
    { 'content-type': 'application/octet-stream' },
    { 'content-type': 'text/html', 'content-disposition': 'attachment' },
    { 'content-type': 'text/html', 'x-oss-force-download': 'true' },
  ])('stops before writing if the OSS viewer is a directory marker or download (%o)', async (headers) => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response('viewer', { headers }))
    vi.stubGlobal('fetch', fetch)
    await expect(publish(testSite, archive, signal, authority)).rejects.toMatchObject({ reason: 'site_unavailable' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('signs one create-only PUT and checks the same object on the public viewer before issuing a link', async () => {
    const { fetch, objects } = uploadFixture()
    const link = new URL(await publish(site, archive, signal, authority))
    const [, , , id, key] = link.hash.split('/')
    if (!id || !key) throw new Error('Missing snapshot ID or key')
    const filename = id + '.zip'
    const path = '/share/sessions/v1/' + filename
    expect(link.href.split('#')[0]).toBe(production.siteBaseUrl)
    expect(fetch).toHaveBeenCalledTimes(5)
    const [, configCall, sts, put, readback] = fetch.mock.calls
    expect(new Request(configCall![0]).url).toBe(production.siteBaseUrl + 'share-config.json')
    expect(sts![0]).toBe('https://gapi-dsh.idealead.com/game-ai-editor-center/upload/sts/token')
    expect(sts![1]).toMatchObject({ method: 'POST', headers: { token: 'account-token' } })
    expect(sts![1]?.body).toBe(JSON.stringify({ libraryId: '1002', type: 1, fileType: 'file', fileName: filename }))
    const signed = new URL(new Request(put![0]).url)
    expect(signed.origin).toBe('https://desktop-dsh-website.oss-cn-guangzhou.aliyuncs.com')
    expect(signed.pathname).toBe(path)
    expect(signed.searchParams.get('x-oss-security-token')).toBe('test-sts')
    expect(signed.searchParams.get('x-oss-signature-version')).toBe('OSS4-HMAC-SHA256')
    expect(signed.searchParams.get('x-oss-signature')).toMatch(/^[0-9a-f]{64}$/u)
    expect(put![1]).toMatchObject({ method: 'PUT', signal, headers: {
      'x-oss-forbid-overwrite': 'true', 'cache-control': 'no-store', 'content-type': 'application/octet-stream',
    } })
    expect(new Request(readback![0]).url).toBe(link.origin + path)
    const bytes = objects.get(path)!
    expect(bytes[0]).toBe(1)
    expect(bytes.includes('confidential test text')).toBe(false)
    for (const [url, init] of fetch.mock.calls) {
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' })
      expect(new Request(url).url).not.toContain(key)
      if (init?.method !== 'POST') expect(new Headers(init?.headers).has('token')).toBe(false)
    }
  })

  it('uses the bucket and region from the grant while keeping the configured read URL', async () => {
    const target = resolveSite({ serviceEnvironment: 'test' })!
    const { fetch } = uploadFixture(target, target.base.origin, {
      bucket: 'new-share-bucket', region: 'oss-cn-beijing', endPoint: 'oss-cn-beijing.aliyuncs.com',
    })
    await publish(target, archive, signal, authority)
    const upload = new URL(new Request(fetch.mock.calls[3]![0]).url)
    expect(upload.origin).toBe('https://new-share-bucket.oss-cn-beijing.aliyuncs.com')
    expect(new Request(fetch.mock.calls[4]![0]).url).toBe(target.dataBase.origin + upload.pathname)
  })

  it.each([
    { bucket: 'bad.bucket' }, { bucket: null }, { region: 'oss-other.example.com' },
    { region: 'oss-cn-beijing' }, { dir: 'sessions/v1/' }, { fileName: 'renamed.zip' },
    { endPoint: 'oss-cn-guangzhou.aliyuncs.com.example.com' }, { fileType: 'image' }, { securityToken: '' },
    { expiration: 'invalid' }, { durationSeconds: 3600 }, { accessKeySecret: '' },
  ])('rejects an untrusted or expired grant before PUT (%o)', async (overrides) => {
    const fetch = transport().mockImplementationOnce(async (_, init) => grant(filenameOf(init), overrides))
    await expect(publish(site, archive, signal, authority)).rejects.toMatchObject({ reason: 'authorization_failed' })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('refreshes a stale grant for the same name before the only PUT', async () => {
    const fetch = transport()
      .mockImplementationOnce(async (_, init) => grant(filenameOf(init), { expiration: new Date(0).toISOString() }))
      .mockImplementationOnce(async (_, init) => grant(filenameOf(init), { securityToken: 'refreshed' }))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
    await expect(publish(site, archive, signal, authority)).rejects.toMatchObject({ reason: 'upload_failed' })
    expect(fetch).toHaveBeenCalledTimes(5)
    expect(fetch.mock.calls[2]![1]?.body).toBe(fetch.mock.calls[3]![1]?.body)
    expect(new URL(new Request(fetch.mock.calls[4]![0]).url).searchParams.get('x-oss-security-token')).toBe('refreshed')
  })

  it('rejects repeated stale grants without trying to upload', async () => {
    const fetch = transport().mockImplementation(async (_, init) => grant(filenameOf(init), { expiration: new Date(0).toISOString() }))
    await expect(publish(site, archive, signal, authority)).rejects.toMatchObject({ reason: 'authorization_failed' })
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('stops before authorization without login and before upload when the account changes', async () => {
    const fetch = transport()
    await expect(publish(site, archive, signal, { ...authority, async getAccessToken() { return '' } }))
      .rejects.toMatchObject({ reason: 'forbidden' })
    expect(fetch).toHaveBeenCalledTimes(2)
    let changed = false
    fetch.mockResolvedValueOnce(pageResponse()).mockResolvedValueOnce(config()).mockImplementationOnce(async (_, init) => {
      changed = true
      return grant(filenameOf(init))
    })
    await expect(publish(site, archive, signal, { ...authority, check() { if (changed) throw new ShareFailure('changed') } }))
      .rejects.toMatchObject({ reason: 'changed' })
    expect(fetch).toHaveBeenCalledTimes(5)
  })

  it.each([409, 403, 503, 201])('never retries a failed or ambiguous PUT (HTTP %s)', async (status) => {
    const fetch = transport().mockImplementationOnce(async (_, init) => grant(filenameOf(init)))
      .mockResolvedValueOnce(new Response('upstream detail', { status }))
    await expect(publish(site, archive, signal, authority)).rejects.toMatchObject({ reason: 'upload_failed' })
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('withholds the link after an unverified write', async () => {
    const fetch = transport().mockImplementationOnce(async (_, init) => grant(filenameOf(init)))
      .mockResolvedValueOnce(new Response(null)).mockResolvedValueOnce(new Response('different bytes'))
    await expect(publish(site, archive, signal, authority)).rejects.toMatchObject({ reason: 'unverified' })
    expect(fetch).toHaveBeenCalledTimes(5)
  })
})
