// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ upload: vi.fn(), request: vi.fn(), binding: vi.fn() }))
vi.mock('@/services/upload/uploadFile', () => ({ uploadFile: mocks.upload }))
vi.mock('../src/request', () => ({ request: mocks.request }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: mocks.binding }))
import type { CollaborationView } from '../src/collaboration/view'
import { importCanvasDocument, parseCanvasDocument } from '../src/collaboration/documentImport'

const file = () => new File(['hello'], 'example.txt', { type: 'text/plain' })
beforeEach(() => {
  mocks.upload.mockReset().mockResolvedValue({ url: 'https://asset.example/document.txt' })
  mocks.request.mockReset().mockResolvedValue({ code: 'SUCCESS', data: { format: 'markdown', markdown: '# 文档' } })
})

it('uploads for the captured canvas and parses with the captured actor', async () => {
  const signal = new AbortController().signal
  const active = () => true
  await expect(parseCanvasDocument(file(), '42', '7', active, signal)).resolves.toBe('# 文档')
  expect(mocks.upload).toHaveBeenCalledWith(expect.any(File), expect.objectContaining({ canvasId: '42', actorUserId: '7', signal }))
  expect(mocks.request).toHaveBeenCalledWith('document-parser-server/api/documents/parse', { oss_url: 'https://asset.example/document.txt' },
    expect.objectContaining({ signal, headers: { 'x-canvas-actor': '7' } }))
})

it('does not parse after the editing lease is lost during upload', async () => {
  let allowed = true
  mocks.upload.mockImplementation(async () => { allowed = false; return { url: 'https://asset.example/document.txt' } })
  await expect(parseCanvasDocument(file(), '42', '7', () => allowed, new AbortController().signal)).rejects.toThrow('画布或节点编辑权已变化')
  expect(mocks.request).not.toHaveBeenCalled()
})

it('rejects an invalid or oversized parse result without returning text', async () => {
  mocks.request.mockResolvedValueOnce({ code: 'SUCCESS', data: { format: 'markdown', markdown: 'x'.repeat(32769) } })
  await expect(parseCanvasDocument(file(), '42', '7', () => true, new AbortController().signal)).rejects.toThrow('超过文本节点容量')
  mocks.request.mockResolvedValueOnce({ code: 'SUCCESS', data: { format: 'html', markdown: '<p>no</p>' } })
  await expect(parseCanvasDocument(file(), '42', '7', () => true, new AbortController().signal)).rejects.toThrow('解析服务未返回有效文本')
})

it('creates a dropped document only with the captured canvas revision', async () => {
  const apply = vi.fn(async () => ['new'])
  const graph = { version: () => '5', apply } as CollaborationView['graph']
  const view = { graph, getState: () => ({ canEdit: true, actorUserId: '7' }), prepareImport: vi.fn(async () => () => true) } as CollaborationView
  mocks.binding.mockReturnValue({ canvasId: '42', collaboration: view })
  await importCanvasDocument(view, file(), { x: 12, y: 20 })
  expect(view.prepareImport).toHaveBeenCalledWith('5')
  expect(apply).toHaveBeenCalledWith({ type: 'create', nodeType: 'text', position: { x: 12, y: 20 }, content: { type: 'text', value: '# 文档' } }, '5')
})

it('does not create a node when the canvas changes while parsing', async () => {
  const apply = vi.fn()
  const graph = { version: () => '5', apply } as CollaborationView['graph']
  const view = { graph, getState: () => ({ canEdit: true, actorUserId: '7' }), prepareImport: vi.fn(async () => () => true) } as CollaborationView
  mocks.binding.mockReturnValue({ canvasId: '42', collaboration: view })
  mocks.request.mockImplementation(async () => { mocks.binding.mockReturnValue(undefined); return { code: 'SUCCESS', data: { format: 'markdown', markdown: '# 文档' } } })
  await expect(importCanvasDocument(view, file(), { x: 12, y: 20 })).rejects.toThrow('画布或节点编辑权已变化')
  expect(apply).not.toHaveBeenCalled()
})
