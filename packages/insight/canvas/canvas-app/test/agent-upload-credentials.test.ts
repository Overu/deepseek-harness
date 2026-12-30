import { afterEach, describe, expect, it, vi } from 'vitest'
import { useUserStore } from '../legacy/src/store/userStore'
import { getUploadCredentials } from '../legacy/src/services/upload/credentialProvider'
import { uploadToAliyunOss } from '../legacy/src/services/upload/providers/aliyunOssProvider'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('ali-oss', () => ({ default: class {
  constructor(private options: { refreshSTSToken: () => Promise<unknown> }) {}
  async put() {
    await this.options.refreshSTSToken()
    return { url: 'https://insight-canvas.oss-cn-hangzhou.aliyuncs.com/audio/stored.wav' }
  }
} }))
const credentials = (userId: string | number = '9223372036854775807') => ({
  userId, accessKeyId: 'key', accessKeySecret: 'secret', securityToken: 'sts',
  bucket: 'insight-canvas', region: 'oss-cn-hangzhou', dir: 'audio/',
  expiration: new Date(Date.now() + 60_000).toISOString(),
})
afterEach(() => vi.unstubAllGlobals())

describe('Host-owned manual upload identity', () => {
  it('requests credentials with no loaded user profile and no client userId', async () => {
    useUserStore.setState({ userInfo: null })
    const fetch = vi.fn().mockResolvedValue(Response.json({ code: 'SUCCESS', data: credentials() }))
    vi.stubGlobal('fetch', fetch)
    await expect(getUploadCredentials('voice.wav')).resolves.toMatchObject({ userId: '9223372036854775807' })
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/desktop-canvas/api/legacy/game-ai-editor-center/upload/sts/token')
    expect(JSON.parse(init.body)).toEqual({ fileName: 'voice.wav', libraryId: '1001', type: 1 })
  })

  it('requests fresh credentials after account changes instead of reusing an iframe cache', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: credentials(103) }))
      .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: credentials(104) }))
    vi.stubGlobal('fetch', fetch)
    expect((await getUploadCredentials('voice.wav')).userId).toBe('103')
    expect((await getUploadCredentials('voice.wav')).userId).toBe('104')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('pins collaborative credentials and refreshes to the original actor', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: credentials(103) }))
      .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: credentials(104) }))
    vi.stubGlobal('fetch', fetch)
    const initial = await getUploadCredentials('voice.wav', '103')
    await expect(uploadToAliyunOss(new File(['audio'], 'voice.wav', { type: 'audio/wav' }), initial, 'stored.wav', { actorUserId: '103' }))
      .rejects.toMatchObject({ code: 'INVALID_STS_RESPONSE' })
    expect(fetch.mock.calls.map(([, init]) => init.headers.get('x-canvas-actor'))).toEqual(['103', '103'])
  })

  it.each([103, 104])('only refreshes an active upload for its original user (refreshed user %i)', async (userId) => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: credentials(103) }))
      .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: credentials(userId) })))
    const initial = await getUploadCredentials('voice.wav')
    const upload = uploadToAliyunOss(new File(['audio'], 'voice.wav', { type: 'audio/wav' }), initial, 'stored.wav', {})
    if (userId === 103) await expect(upload).resolves.toMatchObject({ storedFileName: 'stored.wav' })
    else await expect(upload).rejects.toMatchObject({ code: 'INVALID_STS_RESPONSE' })
  })

  it('binds canvas upload credentials to the acting user and canvas owner directory', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ code: 'SUCCESS', data: { ...credentials('103'), dir: '42/canvas/102395/' } }))
    vi.stubGlobal('fetch', fetch)
    await expect(getUploadCredentials('voice.wav', '103', '102395', '42')).resolves.toMatchObject({ userId: '103', dir: '42/canvas/102395/' })
    const [, init] = fetch.mock.calls[0]
    expect(JSON.parse(init.body)).toEqual({ fileName: 'voice.wav', libraryId: '1001', type: 1, canvasId: '102395' })
    expect(init.headers.get('x-canvas-actor')).toBe('103')
  })

  it.each(['43/canvas/102395/', '42/canvas/44/', '42/', '/42/canvas/102395/'])('rejects a mismatched canvas directory %s', async (dir) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code: 'SUCCESS', data: { ...credentials('103'), dir } })))
    await expect(getUploadCredentials('voice.wav', '103', '102395', '42')).rejects.toMatchObject({ code: 'INVALID_STS_RESPONSE' })
  })

  it('checks the same canvas directory on a credential refresh', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: { ...credentials('103'), dir: '42/canvas/102395/' } }))
      .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: { ...credentials('103'), dir: '43/canvas/102395/' } }))
    vi.stubGlobal('fetch', fetch)
    const initial = await getUploadCredentials('voice.wav', '103', '102395', '42')
    await expect(uploadToAliyunOss(new File(['audio'], 'voice.wav', { type: 'audio/wav' }), initial, 'stored.wav', {
      actorUserId: '103', canvasId: '102395', canvasOwnerId: '42',
    })).rejects.toMatchObject({ code: 'INVALID_STS_RESPONSE' })
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body).canvasId)).toEqual(['102395', '102395'])
  })

  it('rejects canvas credentials without the original actor before making a request', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch)
    await expect(getUploadCredentials('voice.wav', undefined, '102395', '42')).rejects.toMatchObject({ code: 'INVALID_STS_RESPONSE' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    { userId: '0' }, { userId: '9223372036854775808' }, { userId: 9223372036854775807 },
    { securityToken: '' }, { expiration: 'invalid' }, { expiration: new Date(0).toISOString() },
  ])('rejects invalid or expired credentials: %j', async (patch) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code: 'SUCCESS', data: { ...credentials(), ...patch } })))
    await expect(getUploadCredentials('voice.wav')).rejects.toMatchObject({
      code: 'expiration' in patch ? 'STS_EXPIRED' : 'INVALID_STS_RESPONSE',
    })
  })
})


it('binds an editor upload and token refresh to its service environment', async () => {
  const fetcher = vi.fn().mockImplementation(async () => Response.json({ code: 'SUCCESS', data: credentials(103) }))
  vi.stubGlobal('fetch', fetcher)
  const initial = await getUploadCredentials('clip.mp4', '103', undefined, undefined, 'test')
  await uploadToAliyunOss(new File(['video'], 'clip.mp4', { type: 'video/mp4' }), initial, 'stored.mp4', { actorUserId: '103', actorEnvironment: 'test' })
  expect(fetcher.mock.calls.map(([, init]) => init.headers.get('x-canvas-environment'))).toEqual(['test', 'test'])
})
