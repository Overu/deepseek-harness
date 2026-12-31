import { beforeEach, expect, it, vi } from 'vitest'

const mocked = vi.hoisted(() => ({ upload: vi.fn(), request: vi.fn(), validate: vi.fn() }))
vi.mock('@/services/upload/uploadFile', () => ({ uploadFile: mocked.upload }))
vi.mock('@/hooks/useFileUpload', () => ({ validateUploadFile: mocked.validate }))
vi.mock('../src/request', () => ({ request: mocked.request }))

import { uploadCanvasMaterial, validateCanvasMedia } from '../src/collaboration/uploads'

const file = { name: 'test.png', size: 10, type: 'image/png' } as File
const url = 'https://example.com/stored.png'

beforeEach(() => {
  vi.resetAllMocks()
  mocked.upload.mockResolvedValue({ url, duration: 3 })
  mocked.request.mockResolvedValue({ code: 'SUCCESS', data: { assetId: '9', fileUrl: url } })
  mocked.validate.mockResolvedValue({ valid: true })
})

it('registers the uploaded material as a canvas-shared asset under the original account', async () => {
  await validateCanvasMedia('image', file)
  expect(mocked.validate).toHaveBeenCalledWith('image', file)
  await expect(uploadCanvasMaterial('9007199254740993', '42', 'node-1', 'image', file, () => true)).resolves.toBe(url)
  expect(mocked.upload).toHaveBeenCalledWith(file, { strategy: 'auto', actorUserId: '42', signal: undefined })
  expect(mocked.request).toHaveBeenCalledWith('game-ai-editor-center/upload/asset', {
    assetType: 1, fileUrl: url, canvasId: '9007199254740993', nodeId: 'node-1', source: 0,
    sourceType: 'upload', shared: true, duration: 3,
  }, { silentError: true, headers: { 'x-canvas-actor': '42' }, signal: undefined })
})

it('rejects files rejected by native format, size or duration validation before upload', async () => {
  mocked.validate.mockResolvedValue({ valid: false, message: '视频时长不能超过5分钟' })
  await expect(validateCanvasMedia('video', file)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', message: '视频时长不能超过5分钟' })
  expect(mocked.upload).not.toHaveBeenCalled()
})

it('stops before upload or registration when the original editing lease is lost', async () => {
  await expect(uploadCanvasMaterial('7', '42', 'node-1', 'image', file, () => false)).rejects.toMatchObject({ code: 'UPLOAD_PAUSED' })
  expect(mocked.upload).not.toHaveBeenCalled()
  let active = true
  mocked.upload.mockImplementation(async () => { active = false; return { url } })
  await expect(uploadCanvasMaterial('7', '42', 'node-1', 'image', file, () => active)).rejects.toMatchObject({ code: 'UPLOAD_PAUSED' })
  expect(mocked.request).not.toHaveBeenCalled()
})

it('does not return a material after a lost session during registration', async () => {
  let active = true
  mocked.request.mockImplementation(async () => { active = false; return { code: 'SUCCESS', data: { assetId: '9', fileUrl: url } } })
  await expect(uploadCanvasMaterial('7', '42', 'node-1', 'image', file, () => active)).rejects.toMatchObject({ code: 'UPLOAD_PAUSED' })
})

it.each([
  { code: 'SUCCESS', data: true },
  { code: 'FAIL', msg: '没有素材权限' },
  { code: 'SUCCESS', data: { assetId: 'bad', fileUrl: url } },
  { code: 'SUCCESS', data: { assetId: '9', fileUrl: 'https://example.com/other.png' } },
  { code: 'SUCCESS', data: { assetId: '9', fileUrl: 'javascript:alert(1)' } },
])('rejects unsuccessful or invalid material registrations', async (response) => {
  mocked.request.mockResolvedValue(response)
  await expect(uploadCanvasMaterial('7', '42', 'node-1', 'image', file, () => true)).rejects.toBeInstanceOf(Error)
})

it('does not initiate upload after disposal', async () => {
  const controller = new AbortController()
  controller.abort()
  await expect(uploadCanvasMaterial('7', '42', 'node-1', 'audio', file, () => true, controller.signal)).rejects.toMatchObject({ code: 'UPLOAD_PAUSED' })
  expect(mocked.upload).not.toHaveBeenCalled()
})
