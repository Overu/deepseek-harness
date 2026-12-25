import type { Node, XYPosition } from '@xyflow/react'
import { toast } from 'sonner'
import { partitionUploadMediaFiles, resolveUploadMediaType, UNSUPPORTED_MEDIA_FILE_TOAST } from '@/hooks/useFileUpload'
import { getCanvasViewBinding } from '../canvas-service-binding'
import { collaborationMessage } from './error-message'
import type { CreateAction } from './nativeMedia'
import { CollaborationError, MAX_CANVAS_COMMAND_OPERATIONS } from './protocol'
import { canvasUploadCopy, uploadCanvasMaterial, validateCanvasMedia, type CanvasMediaKind } from './uploads'
import type { CollaborationView } from './view'

const copy = {
  duplicate: '重复文件已跳过',
  paused: '请等待画布同步并确认编辑权限',
  interrupted: '部分文件可能已上传，请先核对素材库再重试',
  limit: `一次最多可添加 ${MAX_CANVAS_COMMAND_OPERATIONS} 个素材`,
}
const offset = 40
const uploadFingerprint = (file: File) => JSON.stringify([file.name, file.size, file.lastModified])

/** Resolve the native drop target before validation, then bind all writes to that session. */
export async function importCanvasFiles(view: CollaborationView, files: File[], position: XYPosition,
  targetAt: (kind: CanvasMediaKind) => Node | undefined) {
  const binding = getCanvasViewBinding()
  const { graph, prepareImport } = view
  if (!binding || binding.collaboration !== view || !graph || !prepareImport || !view.getState().canEdit) {
    toast.error(copy.paused)
    return
  }
  const { valid, hasRejected } = partitionUploadMediaFiles(files)
  if (hasRejected) toast.error(UNSUPPORTED_MEDIA_FILE_TOAST)
  const unique = new Map(valid.map(file => [uploadFingerprint(file), file]))
  if (unique.size !== valid.length) toast.info(copy.duplicate)
  if (!unique.size) return
  if (unique.size > MAX_CANVAS_COMMAND_OPERATIONS) { toast.error(copy.limit); return }
  const jobs = [...unique.values()].flatMap((file) => {
    const kind = resolveUploadMediaType(file)
    return kind ? [{ file, kind }] : []
  })
  const target = jobs.length === 1 ? targetAt(jobs[0].kind) : undefined
  const controller = new AbortController()
  const { signal } = controller
  const unregister = binding.onRelease(() => controller.abort())
  const actor = view.getState().actorUserId
  let uploading = false
  try {
    const version = graph.version()
    const verify = () => {
      if (signal.aborted || view !== getCanvasViewBinding()?.collaboration || graph.version() !== version ||
        !view.getState().canEdit || view.getState().actorUserId !== actor) throw new CollaborationError('UPLOAD_PAUSED', canvasUploadCopy.paused)
    }
    await Promise.all(jobs.map(({ kind, file }) => validateCanvasMedia(kind, file)))
    verify()
    if (target) {
      if (!view.material || target.type !== jobs[0].kind) throw new CollaborationError('READ_ONLY', copy.paused)
      const { kind, file } = jobs[0]
      const held = view.getState().selectedId === target.id && view.getState().locked
      if (!held) await view.select(target.id)
      try {
        verify()
        await view.material(target.id, (active) => {
          uploading = true
          return uploadCanvasMaterial(binding.canvasId, actor, target.id, kind, file, active, signal)
        })
      } finally {
        if (!held && !signal.aborted && view.getState().selectedId === target.id &&
          !binding.store.getState().nodes.some(node => node.id === target.id && node.selected)) await view.release(target.id)
      }
      return
    }
    const active = await prepareImport(version)
    const items: CreateAction[] = []
    for (const { file, kind } of jobs) {
      verify()
      const nodeId = crypto.randomUUID()
      uploading = true
      const url = await uploadCanvasMaterial(binding.canvasId, actor, nodeId, kind, file, active, signal)
      const delta = items.length * offset
      items.push({ type: 'create', nodeType: kind, nodeId, content: { type: 'media', url },
        position: { x: position.x + delta, y: position.y + delta } })
    }
    verify()
    if (!active()) throw new CollaborationError('UPLOAD_PAUSED', canvasUploadCopy.paused)
    await graph.apply({ type: 'createBatch', items }, version)
  } catch (error) {
    if (!signal.aborted) toast.error(collaborationMessage(error), uploading ? { description: copy.interrupted } : undefined)
  } finally { unregister() }
}
