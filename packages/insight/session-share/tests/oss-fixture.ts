/** Synthetic upload-center responses and in-memory OSS objects. */
import { vi } from 'vitest'
import { resolveSite } from '../src/host/site.ts'

export const production = {
  serviceEnvironment: 'production',
  dataBaseUrl: '',
  siteBaseUrl: 'https://share.example.com/share/',
}
export const site = resolveSite(production)!
export const testSite = resolveSite({ serviceEnvironment: 'test', siteBaseUrl: 'http://127.0.0.1:4173/' })!
export const authority = { check() {}, async getAccessToken() { return 'account-token' } }
export const pageResponse = () => new Response('<html></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })
export const config = (dataBaseUrl?: string) => Response.json({ version: 1, dataPath: 'sessions/v1/', dataBaseUrl }, { headers: { date: new Date().toUTCString() } })
export const grant = (fileName: string, overrides = {}) => Response.json({
  code: 'SUCCESS',
  data: {
    bucket: 'desktop-dsh-website', region: 'oss-cn-guangzhou', endPoint: 'oss-cn-guangzhou.aliyuncs.com',
    dir: 'share/sessions/v1/', fileType: 'file', fileName,
    accessKeyId: 'test-id', accessKeySecret: 'test-secret', securityToken: 'test-sts',
    expiration: new Date(Date.now() + 900_000).toISOString(), durationSeconds: 900, userId: 123456, url: null, ...overrides,
  },
})

export function filenameOf(init?: RequestInit): string {
  if (typeof init?.body !== 'string') throw new Error('Missing authorization request')
  const body: unknown = JSON.parse(init.body)
  if (!body || typeof body !== 'object' || !('fileName' in body) || typeof body.fileName !== 'string') throw new Error('Missing filename')
  return body.fileName
}

export function transport(dataBaseUrl?: string) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(pageResponse()).mockResolvedValueOnce(config(dataBaseUrl))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

export function uploadFixture(target = site, allowOrigin = target.base.origin, grantOverrides = {}) {
  if (target.kind !== 'oss') throw new Error('Expected OSS destination')
  const objects = new Map<string, Buffer<ArrayBuffer>>()
  const fetch = transport(target.dataBase === target.base ? undefined : target.dataBase.href)
  fetch.mockImplementationOnce(async (_, init) => grant(filenameOf(init), grantOverrides))
  fetch.mockImplementationOnce(async (url, init) => {
    const bytes = Buffer.from(await new Response(init?.body).arrayBuffer())
    objects.set(new URL(new Request(url).url).pathname, bytes)
    return new Response(null)
  }).mockImplementationOnce(async url => new Response(objects.get(new URL(new Request(url).url).pathname), {
    headers: allowOrigin ? { 'access-control-allow-origin': allowOrigin } : {},
  }))
  return { fetch, objects }
}
