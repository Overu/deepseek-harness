// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ credentials: vi.fn(), upload: vi.fn(), duration: vi.fn() }))
vi.mock('../legacy/src/services/upload/credentialProvider', () => ({ getUploadCredentials: f.credentials }))
vi.mock('../legacy/src/services/upload/providers/aliyunOssProvider', () => ({ uploadToAliyunOss: f.upload }))
vi.mock('../legacy/src/services/upload/mediaMetadata', () => ({ getMediaDurationSeconds: f.duration }))
import { uploadFile } from '../legacy/src/services/upload/uploadFile'

afterEach(() => {
  vi.resetAllMocks()
  document.body.replaceChildren()
})

it('requests canvas-scoped credentials and retains identity for upload and refresh', async () => {
  const file = new File(['image'], 'result.png', { type: 'image/png' })
  const credentials = { userId: '103', dir: '42/canvas/102395/' }
  const options = { actorUserId: '103', actorEnvironment: 'test', canvasId: '102395', canvasOwnerId: '42' }
  f.credentials.mockResolvedValue(credentials)
  f.upload.mockResolvedValue({ url: 'https://example.test/result.png' })
  f.duration.mockResolvedValue(undefined)
  await uploadFile(file, options)
  expect(f.credentials).toHaveBeenCalledWith('result.png', '103', '102395', '42', 'test')
  expect(f.upload).toHaveBeenCalledWith(file, credentials, expect.stringMatching(/\.png$/), options)
  expect(f.upload.mock.calls[0][0]).toBe(file)
})

it.each([
  ['director-desk.png', 'image/png'],
  ['director-desk.mp4', 'video/mp4'],
  ['timeline.mp4', 'video/mp4'],
  ['timeline.mp3', 'audio/mpeg'],
])('preserves iframe file bytes and metadata for %s in the OSS window', async (name, type) => {
  const iframe = document.body.appendChild(document.createElement('iframe'))
  const view = iframe.contentDocument!.defaultView!
  const bytes = new Uint8Array([0, 1, 128, 255])
  const file = new view.File([bytes], name, { type, lastModified: 123456 })
  expect(file).not.toBeInstanceOf(File)
  f.credentials.mockResolvedValue({ userId: '103', dir: '42/canvas/102395/' })
  f.upload.mockResolvedValue({ url: 'https://example.test/' + name })
  await uploadFile(file, { actorUserId: '103', canvasOwnerId: '42', canvasId: '102395', strategy: 'auto' })
  const stored: File = f.upload.mock.calls[0][0]
  expect(stored).toBeInstanceOf(File)
  expect(stored).toMatchObject({ name, type, lastModified: 123456, size: bytes.length })
  expect(f.duration.mock.calls[0][0]).toBe(stored)
  const reader = new FileReader()
  const content = new Promise<ArrayBuffer>((resolve, reject) => {
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
  })
  reader.readAsArrayBuffer(stored)
  expect(new Uint8Array(await content)).toEqual(bytes)
})
