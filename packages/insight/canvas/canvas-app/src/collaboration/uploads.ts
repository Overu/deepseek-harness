import { request } from '../request'
import { uploadFile } from '@/services/upload/uploadFile'
import type { UploadMediaType } from '@/hooks/useFileUpload'
import { CollaborationError, decimal } from './protocol'

/** Chinese labels and failure messages for the native media upload control. */
export const canvasUploadCopy = {
  image: '上传图片', video: '上传视频', audio: '上传音频',
  uploading: '正在上传素材…', replace: { image: '替换图片', video: '替换视频', audio: '替换音频' },
  paused: '画布状态已变化，请从素材库确认已上传的素材后重试',
  invalid: '素材登记结果无效', mismatch: '素材登记结果与上传文件不一致',
} as const

export type CanvasMediaKind = UploadMediaType
export const canvasUploadAccept: Record<CanvasMediaKind, string> = {
  image: 'image/*', video: 'video/*',
  audio: '.mp3,.wav,.m4a,.aac,audio/mpeg,audio/mp3,audio/wav,audio/wave,audio/x-wav,audio/mp4,audio/x-m4a,audio/m4a,audio/aac,audio/x-aac',
}

const requireActive = (active: () => boolean, signal?: AbortSignal) => {
  if (signal?.aborted || !active()) throw new CollaborationError('UPLOAD_PAUSED', canvasUploadCopy.paused)
}

/** Validate using the existing native media limits before acquiring a lease.
 * @param kind - Type of the target media node.
 * @param file - The file selected by the user.
 */
export async function validateCanvasMedia(kind: CanvasMediaKind, file: File): Promise<void> {
  const { validateUploadFile } = await import('@/hooks/useFileUpload')
  const result = await validateUploadFile(kind, file)
  if (!result.valid) throw new CollaborationError('INVALID_ARGUMENT', result.message)
}

/** Upload bytes and register their shared canvas asset before submitting the node command.
 * @param canvasId - The active canvas identifier.
 * @param actorUserId - The account that owns the editing session.
 * @param nodeId - The node receiving the material.
 * @param kind - The media type of the node.
 * @param file - A validated file selected by the user.
 * @param active - Checks the original session, node revision and lease.
 * @param signal - Aborts work when the control is disposed.
 * @returns The registered asset URL.
 */
export async function uploadCanvasMaterial(canvasId: string, actorUserId: string, nodeId: string,
  kind: CanvasMediaKind, file: File, active: () => boolean, signal?: AbortSignal): Promise<string> {
  requireActive(active, signal)
  decimal(canvasId)
  decimal(actorUserId)
  const uploaded = await uploadFile(file, { strategy: 'auto', actorUserId, signal })
  requireActive(active, signal)
  return (await registerMaterial(canvasId, actorUserId, nodeId, kind, uploaded, active, signal)).fileUrl
}

/** Register the result against its new child ID before publishing the graph transaction. */
export async function registerMaterial(canvasId: string, actorUserId: string, nodeId: string, kind: CanvasMediaKind,
  uploaded: { url: string; duration?: number }, active: () => boolean, signal?: AbortSignal, tool?: 'directorDeskTool' | 'videoEditorTool' | 'poseTool' | 'imageEditorTool' | 'audioClipTool' | 'videoClipTool' | 'storyboardTool', shared = true, environment?: string) {
  requireActive(active, signal)
  const response = await request<boolean | { assetId: string; fileUrl: string; localExportReceipt?: string }>('game-ai-editor-center/upload/asset', {
    assetType: { image: 1, video: 2, audio: 3 }[kind], fileUrl: uploaded.url, canvasId, nodeId,
    source: tool ? 1 : 0, sourceType: tool ? 'workflow' : 'upload', ...(tool && { localToolKey: tool }), shared,
    ...(uploaded.duration === undefined ? {} : { duration: uploaded.duration }),
  }, { silentError: true, headers: { 'x-canvas-actor': actorUserId, ...(environment && { 'x-canvas-environment': environment }) }, signal })
  requireActive(active, signal)
  if (response.code !== 'SUCCESS') throw new CollaborationError(String(response.code), response.msg || '素材登记失败，请重试')
  const asset = response.data ?? response.body
  // Personal uploads acknowledge the file without issuing a shared asset ID or receipt.
  if (!shared && asset === true) return { fileUrl: uploaded.url, localExportReceipt: undefined }
  if (!asset || typeof asset !== 'object' || !asset.fileUrl || !/^https?:\/\//i.test(asset.fileUrl)) throw new CollaborationError('INVALID_PROTOCOL', canvasUploadCopy.invalid)
  decimal(asset.assetId)
  if (asset.fileUrl !== uploaded.url) throw new CollaborationError('INVALID_PROTOCOL', canvasUploadCopy.mismatch)
  return asset
}
