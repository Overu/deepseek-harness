import { uploadFile } from '@/services/upload/uploadFile'
import { request } from '../request'
import { MAX_CONTENT_LENGTH } from '../../../src/shared/canvas-agent-protocol'
import { getCanvasViewBinding } from '../canvas-service-binding'
import type { CollaborationView } from './view'

/** Formats accepted by the baseline document parser. */
export const DOCUMENT_UPLOAD_POLICY = { allowedExtensions: ['.doc', '.docx', '.xlsx', '.txt', '.md', '.csv'], maxSizeBytes: 10 * 1024 * 1024 }

/** Whether a filename has a supported document extension. */
export const isCanvasDocument = (file: File) => DOCUMENT_UPLOAD_POLICY.allowedExtensions.includes(file.name.slice(file.name.lastIndexOf('.')).toLowerCase())

/** Parse a document while its original canvas and editing grant remain active. */
export async function parseCanvasDocument(
  file: File,
  canvasId: string,
  actorUserId: string,
  active: () => boolean,
  signal: AbortSignal,
): Promise<string> {
  const check = () => { signal.throwIfAborted(); if (!active()) throw new Error('画布或节点编辑权已变化，请重新选择') }
  check()
  if (!file.size) throw new Error('无法导入空文档')
  const uploaded = await uploadFile(file, { policy: DOCUMENT_UPLOAD_POLICY, strategy: 'auto', canvasId, actorUserId, signal })
  check()
  const response = await request<{ format: string; markdown: string }>('document-parser-server/api/documents/parse', { oss_url: uploaded.url }, { signal, silentError: true, headers: { 'x-canvas-actor': actorUserId } })
  check()
  const markdown = response.data?.markdown
  if (response.code !== 'SUCCESS' || response.data?.format !== 'markdown' || typeof markdown !== 'string' || !markdown.trim())
    throw new Error(response.msg || '解析服务未返回有效文本')
  if (markdown.length > MAX_CONTENT_LENGTH) throw new Error('解析后的文档内容超过文本节点容量，请拆分文档后导入')
  return markdown
}

/** Create one text node after parsing a document against the original canvas version. */
export async function importCanvasDocument(view: CollaborationView, file: File, position: { x: number; y: number }): Promise<void> {
  const binding = getCanvasViewBinding()
  const state = view.getState()
  if (!binding || binding.collaboration !== view || !view.graph || !view.prepareImport || !state.canEdit) throw new Error('画布当前不可编辑')
  const version = view.graph.version()
  const current = await view.prepareImport(version)
  const controller = new AbortController()
  const active = () => current() && getCanvasViewBinding() === binding && view.getState().actorUserId === state.actorUserId
  const text = await parseCanvasDocument(file, binding.canvasId, state.actorUserId, active, controller.signal)
  if (!active()) throw new Error('画布或节点编辑权已变化，请重新选择')
  await view.graph.apply({ type: 'create', nodeType: 'text', position, content: { type: 'text', value: text } }, version)
}
