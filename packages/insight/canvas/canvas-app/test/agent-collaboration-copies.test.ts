// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { CanvasCopies } from '../src/collaboration/copies'
import { CollaborationError } from '../src/collaboration/protocol'

beforeEach(() => localStorage.clear())

it('retains the original backup intent after a lost response and queries without another submission', async () => {
  const notFound = new CollaborationError('NOT_FOUND', 'not found')
  const request = vi.fn().mockRejectedValueOnce(notFound).mockRejectedValueOnce(new Error('response lost'))
  const copies = new CanvasCopies('7', '8', localStorage, request, 'test')
  const original = copies.prepare('12', '副本')
  await expect(copies.resolve(original, false, true)).rejects.toThrow('response lost')
  expect(copies.current()).toEqual(original)
  request.mockRejectedValueOnce(notFound)
  await expect(copies.resolve(original)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(request.mock.calls.map(call => call[2] ?? 'POST')).toEqual(['GET', 'POST', 'GET'])
  const result = { copyRequestId: original.intent.copyRequestId, sourceCanvasId: '7', sourceVersion: '12', status: 'DONE', targetCanvasId: '9', errorCode: null }
  request.mockResolvedValueOnce(result)
  const resolved = await copies.resolve(original)
  expect(resolved.result).toEqual(result)
  copies.dismiss(resolved)
  expect(copies.current()).toBeNull()
})

it('isolates account and environment, rejects mismatched receipts and keeps unresolved originals', async () => {
  const request = vi.fn()
  const copies = new CanvasCopies('7', '8', localStorage, request, 'test')
  const original = copies.prepare('12', '副本')
  expect(new CanvasCopies('7', '9', localStorage, request, 'test').current()).toBeNull()
  expect(new CanvasCopies('7', '8', localStorage, request, 'production').current()).toBeNull()
  expect(() => copies.prepare('13', '另一个')).toThrow('请先确认原备份结果')
  expect(() => copies.dismiss(original)).toThrow('备份尚未结束')
  request.mockResolvedValueOnce({ copyRequestId: original.intent.copyRequestId, sourceCanvasId: '7', sourceVersion: '13', status: 'DONE', targetCanvasId: '9', errorCode: null })
  await expect(copies.resolve(original)).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  expect(copies.current()).toEqual(original)
})
