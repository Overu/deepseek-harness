import { expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ credentials: vi.fn(), upload: vi.fn(), duration: vi.fn() }))
vi.mock('../legacy/src/services/upload/credentialProvider', () => ({ getUploadCredentials: f.credentials }))
vi.mock('../legacy/src/services/upload/providers/aliyunOssProvider', () => ({ uploadToAliyunOss: f.upload }))
vi.mock('../legacy/src/services/upload/mediaMetadata', () => ({ getMediaDurationSeconds: f.duration }))
vi.mock('../../src/shared/upload/policies.ts', () => ({ assertUploadFile: vi.fn() }))
vi.mock('../../src/shared/upload/url.ts', () => ({ createStoredFileName: () => 'result.png' }))
import { uploadFile } from '../legacy/src/services/upload/uploadFile'

it('requests canvas-scoped credentials and retains identity for upload and refresh', async () => {
  const file = new File(['image'], 'result.png', { type: 'image/png' })
  const credentials = { userId: '103', dir: '42/canvas/102395/' }
  const options = { actorUserId: '103', actorEnvironment: 'test', canvasId: '102395', canvasOwnerId: '42' }
  f.credentials.mockResolvedValue(credentials)
  f.upload.mockResolvedValue({ url: 'https://example.test/result.png' })
  f.duration.mockResolvedValue(undefined)
  await uploadFile(file, options)
  expect(f.credentials).toHaveBeenCalledWith('result.png', '103', '102395', '42', 'test')
  expect(f.upload).toHaveBeenCalledWith(file, credentials, 'result.png', options)
})
