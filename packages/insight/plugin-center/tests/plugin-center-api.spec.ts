/** Desktop fetches only the authorized recommendation and never sends Main credentials to storage. */
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CENTER_NAME, CenterApiError, createCenterApi, type CenterAccountProfile } from '../src/host/plugin-center-api.ts'

const kernel = '0.3.0-rc.2'
const token = 'test-only-account-secret'
const releaseId = 'c'.repeat(32)
// Two empty tar end blocks exercise transport and gzip checks. DSH owns the bundle metadata checks.
const tgz = gzipSync(Buffer.alloc(1024), { level: 0 })
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const candidate = { versionId: '5123456789012345678', pluginVersion: '1.4.0+build.2', sha256: digest(tgz), fileSize: tgz.length, dshVersion: kernel }
const row = {
  ...candidate, pluginId: CENTER_NAME, packageName: CENTER_NAME, source: 'INSIGHT',
  packageFormat: 'tgz', versionSource: 'AUTO', dshVersionSource: 'MATCHED', isRecommended: true,
}
const signature = '?x-oss-signature-version=OSS4-HMAC-SHA256&x-oss-date=20261218T010203Z&x-oss-expires=60'
  + '&x-oss-credential=fixture%2F20261218%2Fcn-shenzhen%2Foss%2Faliyun_v4_request&x-oss-signature=' + 'a'.repeat(64)
const storagePath = (directory = 'test', sha = candidate.sha256) =>
  `https://insight-dsh-plugin.oss-cn-shenzhen.aliyuncs.com/dsh-plugins/${directory}/releases/${CENTER_NAME}/1.4.0%2Bbuild.2/${releaseId}/${sha}.tgz`
const ticket = { ...row, releaseId, downloadMode: 'public', url: storagePath() }
const success = (data: unknown) => Response.json({ code: 200, data })

function fixture(environment: CenterAccountProfile['environment'] = 'test') {
  const profile: CenterAccountProfile = { userId: '13', environment }
  const serviceBaseUrls = {
    test: 'https://gapi-test.insight-aigc.com/insight-harness-service',
    production: 'https://gapi-dsh.idealead.com/insight-harness-service',
  }
  const account = { getProfile: vi.fn(async () => profile), getAccessToken: vi.fn(async () => token) }
  const transport = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', transport)
  const controller = new AbortController()
  return { api: createCenterApi({ account, serviceBaseUrls }, kernel), transport, account, profile, controller, signal: controller.signal }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('account-bound plugin center releases', () => {
  it.each([
    ['test', 'https://gapi-test.insight-aigc.com', 'test', 'public'],
    ['production', 'https://gapi-dsh.idealead.com', 'prod', 'private'],
  ] as const)('requests only the %s recommendation, reauthorizes and isolates the OSS request', async (environment, origin, directory, downloadMode) => {
    const { api, transport, account, signal } = fixture(environment)
    const url = storagePath(directory) + (downloadMode === 'private' ? signature : '')
    transport.mockResolvedValueOnce(success({ ...row, sha256: candidate.sha256.toUpperCase(), secret: token }))
      .mockResolvedValueOnce(success({ ...ticket, downloadMode, url }))
      .mockResolvedValueOnce(new Response(tgz))
    const selected = await api.recommended(signal)
    expect(selected).toEqual(candidate)
    account.getAccessToken.mockResolvedValueOnce('refreshed-token')
    expect(await api.download(selected, signal)).toEqual(tgz)
    const gateway = origin + '/insight-harness-service/api/desktop/plugins/'
    expect(transport.mock.calls.map(([address]) => address instanceof URL ? address.href : address)).toEqual([
      gateway + CENTER_NAME + '?dshVersion=' + kernel,
      gateway + 'versions/' + candidate.versionId + '/download?dshVersion=' + kernel,
      url,
    ])
    const options = transport.mock.calls.map(([, init]) => init)
    for (const init of options) {
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' })
      expect(init?.signal).toBeInstanceOf(AbortSignal)
    }
    expect(options[0]).toMatchObject({ method: 'GET', headers: { token, extinfo: '{"client_type":"Desktop"}' } })
    expect(options[1]).toMatchObject({ method: 'POST', headers: { token: 'refreshed-token' } })
    expect(options[2]?.headers).toBeUndefined()
  })

  it('accepts a 100 MiB recommendation and stops before reading a larger archive', async () => {
    const { api, transport, signal } = fixture()
    const fileSize = 100 * 1024 * 1024
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({ cancel }), { headers: { 'content-length': String(fileSize + 1) } })
    transport.mockResolvedValueOnce(success({ ...row, fileSize }))
      .mockResolvedValueOnce(success({ ...ticket, fileSize }))
      .mockResolvedValueOnce(response)
    const selected = await api.recommended(signal)
    expect(selected.fileSize).toBe(fileSize)
    await expect(api.download(selected, signal)).rejects.toMatchObject({ countFailure: true })
    expect(transport).toHaveBeenCalledTimes(3)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each([
    { source: 'THIRD_PARTY' }, { pluginId: 'other' }, { packageName: 'other' }, { packageFormat: 'zip' },
    { versionId: 42 }, { versionId: '../x' }, { versionSource: 'MANUAL' }, { dshVersionSource: 'MANUAL' },
    { dshVersion: '0.3.0' }, { pluginVersion: 'latest' }, { isRecommended: false },
    { fileSize: 0 }, { fileSize: 100 * 1024 * 1024 + 1 }, { sha256: '0'.repeat(63) },
  ])('rejects an unauthorized or incompatible recommendation %o', async (invalid) => {
    const { api, transport, signal } = fixture()
    transport.mockResolvedValueOnce(success({ ...row, ...invalid }))
    await expect(api.recommended(signal)).rejects.toMatchObject({ countFailure: false })
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it.each([
    { versionId: '123' }, { pluginVersion: '1.4.1' }, { isRecommended: false }, { source: 'THIRD_PARTY' },
    { fileSize: 1 }, { sha256: 'f'.repeat(64) }, { dshVersion: '0.2.0' }, { packageName: 'other' },
  ])('stops before OSS when the ticket has changed %o', async (changed) => {
    const { api, transport, signal } = fixture()
    transport.mockResolvedValueOnce(success({ ...ticket, ...changed }))
    await expect(api.download(candidate, signal)).rejects.toMatchObject({ countFailure: false })
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it.each([
    { url: 'https://other.example/' }, { url: storagePath('prod') }, { url: storagePath() + '?' },
    { url: storagePath() + signature }, { url: storagePath().replace('/test/', '/prod/../test/') },
    { downloadMode: 'private' }, { downloadMode: null }, { releaseId: undefined },
    ...['expires=61', 'date=20261219T010203Z', 'credential=forged', 'signature-version=OTHER'].map(value => ({
      downloadMode: 'private', url: storagePath() + signature + '&x-oss-' + value,
    })),
    { downloadMode: 'private', url: storagePath() + signature.replace('expires=60', 'expires=61') },
    { downloadMode: 'private', url: storagePath() + signature.replace('cn-shenzhen', 'cn-beijing') },
  ])('rejects mismatched OSS paths and signatures (#%#)', async (changed) => {
    const { api, transport, signal } = fixture()
    transport.mockResolvedValueOnce(success({ ...ticket, ...changed }))
    await expect(api.download(candidate, signal)).rejects.toMatchObject({ countFailure: false })
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it.each([{ userId: '14' }, { environment: 'production' }] as const)(
    'rejects a changed account or environment before requesting a download ticket (#%#)', async (changed) => {
      const { api, transport, account, profile, signal } = fixture()
      transport.mockResolvedValueOnce(success(row))
      const release = await api.recommended(signal)
      account.getProfile.mockResolvedValueOnce({ ...profile, ...changed })
      await expect(api.download(release, signal)).rejects.toThrow(/账号已变更/u)
      expect(transport).toHaveBeenCalledTimes(1)
      expect(account.getAccessToken).toHaveBeenCalledTimes(1)
    },
  )

  it('honors cancellation before authentication and during the request', async () => {
    const { api, transport, account, signal, controller } = fixture()
    await expect(api.recommended(AbortSignal.abort())).rejects.toThrow(/取消/u)
    expect(account.getProfile).not.toHaveBeenCalled()
    transport.mockImplementationOnce(async () => {
      controller.abort()
      return success(row)
    })
    await expect(api.recommended(signal)).rejects.toThrow(/取消/u)
    expect(transport.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })

  it('does not leak rejected upstream bodies, credentials, or signed URLs', async () => {
    const { api, transport, signal } = fixture()
    transport.mockResolvedValueOnce(new Response(token, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ code: 403, msg: token }))
      .mockRejectedValueOnce(new Error(token))
      .mockResolvedValueOnce(success({ ...ticket, downloadMode: 'private', url: ticket.url + signature }))
      .mockResolvedValueOnce(new Response(token + signature, { status: 403 }))
    await expect(api.recommended(signal)).rejects.toThrow(/重新登录/u)
    await expect(api.recommended(signal)).rejects.toThrow(/暂无可用推荐版/u)
    for (const action of [() => api.recommended(signal), () => api.download(candidate, signal)]) {
      const error = await action().catch((reason: unknown) => reason)
      expect(error).toBeInstanceOf(CenterApiError)
      expect(error).toMatchObject({ countFailure: false })
      expect(String(error)).not.toMatch(/test-only-account-secret|x-oss-/u)
    }
  })

  it('bounds gateway metadata both before reading and while streaming it', async () => {
    const { api, transport, signal } = fixture()
    const length = 4 * 1024 * 1024 + 1
    transport.mockResolvedValueOnce(new Response('x', { headers: { 'content-length': String(length) } }))
      .mockResolvedValueOnce(new Response(new Uint8Array(length)))
    await expect(api.recommended(signal)).rejects.toThrow(/发布信息过大/u)
    await expect(api.recommended(signal)).rejects.toThrow(/发布信息过大/u)
  })

  it.each([tgz.subarray(1), Buffer.alloc(tgz.length), Buffer.alloc(tgz.length + 1)])('counts invalid size or digest (#%#)', async (bytes) => {
    const { api, transport, signal } = fixture()
    transport.mockResolvedValueOnce(success(ticket)).mockResolvedValueOnce(new Response(bytes))
    await expect(api.download(candidate, signal)).rejects.toMatchObject({ countFailure: true })
  })

  it.each([Buffer.from('invalid'), gzipSync(Buffer.alloc(60_000)), gzipSync(Buffer.from('truncated'))])(
    'counts invalid TGZ or excessive expansion even with the announced hash (#%#)', async (bytes) => {
      const { api, transport, signal } = fixture()
      const release = { ...candidate, fileSize: bytes.length, sha256: digest(bytes) }
      transport.mockResolvedValueOnce(success({ ...ticket, ...release, url: storagePath('test', release.sha256) }))
        .mockResolvedValueOnce(new Response(bytes))
      await expect(api.download(release, signal)).rejects.toMatchObject({ countFailure: true })
    },
  )
})
