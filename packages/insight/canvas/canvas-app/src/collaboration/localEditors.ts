import { uploadFile } from '@/services/upload/uploadFile'
import { loadIntrinsicMediaDimensions } from '@/components/canvasFlow/utils/mediaDimensionLoader'
import { getMediaDimensionPolicy, resolveMediaNodeDimensions } from '@/components/canvasFlow/utils/mediaDimensions'
import { planDirectorProject, planDirectorExport } from './directorDesk/operations'
import { assertDirectorProjectSafe } from './directorDesk/projectSafety'
import type { DirectorDeskProject, DirectorDeskSession, DirectorDeskPreparedExport } from './directorDesk/types'
import type { VideoEditorSession } from './videoEditor/session'
import { planVideoEditorOutput, videoEditorInputs } from './videoEditor/output'
import { CollaborationError } from './protocol'
import { validateCanvasMaterialUrl } from './nativeMedia'
import { registerMaterial } from './uploads'
import type { ToolLease } from './specialty'
import { CanvasAgentError } from '../../../src/shared/canvas-agent-protocol'
import { createEditorExportMarker } from './editorExportMarker'
import { UploadError } from '../../../src/shared/upload/errors'

/** Editor operations backed by either shared leases or the personal canvas write queue. */
export type LocalEditorLease = Pick<ToolLease, 'id' | 'environment' | 'recordActivity' | 'project' | 'snapshot' | 'catalog' | 'assertActive' | 'assertExport' | 'subscribe' | 'commit'>

/** Whether a failed upload can have stored an object.
 * @param error - The upload or credential failure.
 * @returns False only when file validation, credentials or storage authorization rejected the upload.
 */
export function editorUploadUncertain(error: unknown): boolean {
  return !(error instanceof UploadError) || !['INVALID_FILE', 'USER_NOT_READY', 'STS_REQUEST_FAILED',
    'INVALID_STS_RESPONSE', 'STS_EXPIRED', 'OSS_AUTH_FAILED'].includes(error.code)
}

function exporter(lease: LocalEditorLease) {
  const { canvasId, actorUserId, ownerUserId, writeProtocol } = lease.snapshot()
  const check = () => { lease.assertExport(); return true }
  return {
    async upload(file: File) {
      check()
      const controller = new AbortController()
      const dispose = lease.subscribe(() => {
        try { check() } catch (error) { controller.abort(error) }
      })
      try {
        const result = await uploadFile(file, { actorUserId, actorEnvironment: lease.environment, ...(writeProtocol === 'COLLAB' ? { canvasId, canvasOwnerId: ownerUserId } : {}), strategy: 'auto', signal: controller.signal })
        validateCanvasMaterialUrl(result.url)
        return result
      } finally { dispose() }
    },
    register(id: string, kind: 'audio' | 'video' | 'image', upload: { url: string; duration?: number }, tool: 'directorDeskTool' | 'videoEditorTool') {
      return registerMaterial(canvasId, actorUserId, id, kind, upload, check, undefined, tool, writeProtocol === 'COLLAB', lease.environment)
    },
  }
}

type Upload = { url: string; duration?: number }
type Registration = Awaited<ReturnType<ReturnType<typeof exporter>['register']>>
type PendingExport = {
  key: string
  id: string
  edgeId: string
  time: string
  kind: 'video' | 'audio' | 'image'
  upload?: Upload
  asset?: Registration
  uploading?: Promise<Upload>
  publishing?: Promise<void>
  uploadUnknown?: boolean
  registrationUnknown?: boolean
  commitUnknown?: boolean
  borrowers?: number
  completed?: boolean
}

async function fileKey(file: File, kind: PendingExport['kind'], project = ''): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
  return JSON.stringify([kind, file.type, hex, project])
}
function hashTogether() {
  let count = 0
  let drain: Promise<void> | undefined
  let resolveDrain: (() => void) | undefined
  let lookups = 0
  let settled: Promise<void> | undefined
  let resolveSettled: (() => void) | undefined
  return {
    async key(file: File, kind: PendingExport['kind'], project = '') {
      if (!settled) settled = new Promise<void>((resolve) => { resolveSettled = resolve })
      lookups++
      let ended = false
      const end = () => {
        if (ended) return
        ended = true
        lookups--
        if (!lookups) {
          resolveSettled?.()
          settled = undefined
          resolveSettled = undefined
        }
      }
      if (!drain) drain = new Promise<void>((resolve) => { resolveDrain = resolve })
      const batch = drain
      count++
      try {
        let key: string
        try { key = await fileKey(file, kind, project) }
        finally {
          count--
          if (!count) {
            resolveDrain?.()
            drain = undefined
            resolveDrain = undefined
          }
        }
        await batch
        return { key, end }
      } catch (error) { end(); throw error }
    },
    async finish(remove: () => void) {
      while (settled) await settled
      remove()
    },
  }
}
function isUncertain(error: unknown) {
  if (error instanceof CanvasAgentError) return error.code === 'SUBMISSION_UNKNOWN'
  return !(error instanceof CollaborationError) || error.retryable ||
    ['UPLOAD_PAUSED', 'INVALID_PROTOCOL', 'SUBMISSION_UNKNOWN', 'REQUEST_RESULT_UNKNOWN', 'COMMAND_RESULT_UNKNOWN'].includes(error.code)
}
const projectContent = (value: unknown) => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item)

function newPending(key: string, kind: PendingExport['kind']): PendingExport {
  return { key, kind, id: crypto.randomUUID(), edgeId: crypto.randomUUID(), time: new Date().toISOString() }
}
function confirmed(lease: LocalEditorLease, nodeId: string, entry: PendingExport, edgeId: string): boolean {
  const snapshot = lease.snapshot()
  const nodes = [...snapshot.graph.nodes, ...snapshot.graph.virtualNodes ?? []]
  const edges = [...snapshot.graph.edges, ...snapshot.graph.virtualEdges ?? []]
  const child = nodes.find(node => node.id === entry.id)
  const edge = edges.find(item => item.id === edgeId)
  const source = nodes.find(node => node.id === nodeId)
  if (!child || !edge || !source) return false
  if (child?.type === entry.kind && child.data.value === entry.upload?.url && edge?.source === nodeId && edge.target === entry.id &&
    edge.sourceHandle === entry.kind + '_source' && edge.targetHandle === entry.kind + '_target' && source?.data.value === entry.upload?.url)
    return true
  throw new CollaborationError('VERSION_CONFLICT', '原导出结果已变化，请在画布中核对')
}

/** Bind a video editor project and its exported output to one selected tool. */
export function createVideoEditorSession(lease: LocalEditorLease, storage: Storage = window.localStorage): VideoEditorSession {
  const { id: nodeId, assertActive, subscribe, snapshot, project } = lease
  const { canvasId, actorUserId, isOwner } = snapshot()
  const outputs = exporter(lease)
  const marker = createEditorExportMarker(lease, 'videoEditorTool', storage)
  const pending = new Map<string, PendingExport>()
  const byUrl = new Map<string, PendingExport>()
  const hash = hashTogether()
  let uncertain: { document: unknown; mediaRefs: unknown[] } | undefined
  return {
    exportRecovery: marker,
    canvasId, actorUserId, environment: lease.environment, isOwner, nodeId, assertActive, recordActivity: lease.recordActivity, subscribe,
    initialMedia: videoEditorInputs(snapshot(), nodeId),
    getProject: project.read,
    async saveProject({ document, mediaRefs }) {
      if (uncertain) {
        const saved = await project.read()
        if (!saved || typeof saved !== 'object' || !('document' in saved) || !('mediaRefs' in saved) ||
            projectContent({ document: saved.document, mediaRefs: saved.mediaRefs }) !== projectContent(uncertain))
          throw new CollaborationError('COMMAND_RESULT_UNKNOWN', '工程保存结果尚未确认，请重新打开剪辑器核对')
        uncertain = undefined
        if (projectContent({ document, mediaRefs }) === projectContent({
          document: saved.document, mediaRefs: saved.mediaRefs })) return saved
      }
      try { return await project.write(document, mediaRefs) }
      catch (error) {
        if (isUncertain(error)) uncertain = { document, mediaRefs }
        throw error
      }
    },
    async upload(file) {
      if (!/^(video|audio)\//.test(file.type)) throw new CollaborationError('INVALID_ARGUMENT', '请导出音频或视频文件')
      lease.assertExport()
      const kind = file.type.startsWith('audio/') ? 'audio' : 'video'
      const { key, end } = await hash.key(file, kind)
      let entry: PendingExport
      let borrowed = false
      try {
        lease.assertExport()
        const existing = pending.get(key)
        entry = existing ?? newPending(key, kind)
        if (!existing) pending.set(key, entry)
        if (entry.completed) throw new CollaborationError('EDITOR_BUSY', '正在完成上一次导出，请稍后重试')
        if (entry.upload) {
          entry.borrowers = (entry.borrowers ?? 0) + 1
          borrowed = true
        }
      } finally { end() }
      if (entry.uploadUnknown) throw new CollaborationError('UPLOAD_RESULT_UNKNOWN', '上传结果未确认，请在素材库核对后重新操作')
      if (entry.upload) return entry.upload.url
      if (!entry.uploading) {
        const target = entry
        target.uploading = (async () => {
          await marker.begin({ node: target.id, edge: target.edgeId, kind: target.kind })
          return outputs.upload(file)
        })().then((result) => {
          const prior = byUrl.get(result.url)
          if (prior && prior !== target) throw new CollaborationError('VERSION_CONFLICT', '导出地址与另一个待完成结果重复')
          target.upload = result
          byUrl.set(result.url, target)
          return result
        }).catch((error) => {
          if (!target.upload) {
            target.uploadUnknown = editorUploadUncertain(error)
            if (!target.uploadUnknown) marker.finish({ node: target.id, edge: target.edgeId, kind: target.kind })
          }
          throw error
        })
          .finally(() => { target.uploading = undefined })
      }
      const upload = entry.uploading
      if (!upload) throw new CollaborationError('INVALID_PROTOCOL', '导出上传状态无效')
      const result = await upload
      lease.assertExport()
      if (!borrowed) entry.borrowers = (entry.borrowers ?? 0) + 1
      return result.url
    },
    async attachExport(result) {
      const entry = byUrl.get(result.url)
      if (!entry?.upload || entry.kind !== result.mediaType) throw new CollaborationError('INVALID_ARGUMENT', '请核对本次剪辑的导出文件')
      if (entry.borrowers) entry.borrowers--
      if (entry.completed) {
        if (!entry.borrowers) { pending.delete(entry.key); byUrl.delete(result.url) }
        return
      }
      if (entry.publishing) return entry.publishing
      const target = entry
      target.publishing = (async () => {
        if (target.commitUnknown) {
          if (!confirmed(lease, nodeId, target, target.edgeId))
            throw new CollaborationError('COMMAND_RESULT_UNKNOWN', '画布提交结果未确认，请等待同步并核对')
        } else {
          lease.assertExport()
          if (target.registrationUnknown) throw new CollaborationError('ASSET_RESULT_UNKNOWN', '素材登记结果未确认，请在素材库核对')
          if (!target.asset) {
            try { target.asset = await outputs.register(target.id, result.mediaType, target.upload!, 'videoEditorTool') }
            catch (error) { target.registrationUnknown = isUncertain(error); throw error }
          }
          lease.assertExport()
          const operations = planVideoEditorOutput(snapshot(), nodeId, result, lease.catalog(),
            { node: target.id, edge: target.edgeId }, target.time)
          try {
            await lease.commit(operations)
          } catch (error) {
            if (isUncertain(error)) target.commitUnknown = true
            throw error
          }
        }
        await hash.finish(() => {
          marker.finish({ node: target.id, edge: target.edgeId, kind: target.kind })
          target.completed = true
          if (!target.borrowers) {
            pending.delete(target.key)
            byUrl.delete(result.url)
          }
        })
      })().finally(() => { target.publishing = undefined })
      return target.publishing
    },
  }
}

/** Save scene changes and publish a registered export in one graph transaction. */
export function createDirectorSession(lease: LocalEditorLease, storage: Storage = window.localStorage): DirectorDeskSession {
  const { id: nodeId, assertActive, snapshot } = lease
  const { canvasId, graph } = snapshot()
  const params = graph.nodes.find(node => node.id === nodeId)?.data.params
  const previous = params && typeof params === 'object' && !Array.isArray(params) ? params.directorProject : undefined
  if (previous != null) assertDirectorProjectSafe(previous)
  const outputs = exporter(lease)
  const marker = createEditorExportMarker(lease, 'directorDeskTool', storage)
  const pending = new Map<string, PendingExport & { dimensions?: { width: number; height: number }; project: DirectorDeskProject }>()
  const hash = hashTogether()
  return {
    exportRecovery: marker,
    canvasId, nodeId, assertActive, recordActivity: lease.recordActivity,
    initialProject: previous ? structuredClone(previous) : undefined,
    async saveProject(project) {
      assertActive()
      assertDirectorProjectSafe(project)
      await lease.commit(planDirectorProject(snapshot(), nodeId, project))
    },
    export: publish,
  }
  async function publish({ file, kind }: DirectorDeskPreparedExport, project: DirectorDeskProject) {
    lease.assertExport()
    assertDirectorProjectSafe(project)
    if (file.type !== (kind === 'image' ? 'image/png' : 'video/mp4'))
      throw new CollaborationError('INVALID_ARGUMENT', '导演台导出文件类型无效')
    const savedProject = structuredClone(project)
    const { key, end } = await hash.key(file, kind, JSON.stringify(savedProject))
    let entry: PendingExport & { dimensions?: { width: number; height: number }; project: DirectorDeskProject }
    try {
      const existing = pending.get(key)
      entry = existing ?? { ...newPending(key, kind), project: savedProject }
      if (!existing) pending.set(key, entry)
    } finally { end() }
    if (entry.publishing) return entry.publishing
    const target = entry
    target.publishing = (async () => {
      if (target.commitUnknown) {
        if (!confirmed(lease, nodeId, target, `director-export-${nodeId}-${target.id}`))
          throw new CollaborationError('COMMAND_RESULT_UNKNOWN', '画布提交结果未确认，请等待同步并核对')
      } else {
        lease.assertExport()
        if (!target.dimensions) {
          const policy = getMediaDimensionPolicy(kind)
          const local = URL.createObjectURL(file)
          const intrinsic = await loadIntrinsicMediaDimensions(kind, local).finally(() => URL.revokeObjectURL(local))
          const dimensions = policy && intrinsic && resolveMediaNodeDimensions(intrinsic, policy)
          if (!dimensions) throw new CollaborationError('INVALID_ARGUMENT', '无法确认导演台导出尺寸')
          target.dimensions = dimensions
        }
        lease.assertExport()
        if (target.uploadUnknown) throw new CollaborationError('UPLOAD_RESULT_UNKNOWN', '上传结果未确认，请在素材库核对后重新操作')
        if (!target.upload) {
          await marker.begin({ node: target.id, edge: `director-export-${nodeId}-${target.id}`, kind: target.kind })
          try { target.upload = await outputs.upload(file) }
          catch (error) {
            target.uploadUnknown = editorUploadUncertain(error)
            if (!target.uploadUnknown) marker.finish({ node: target.id, edge: `director-export-${nodeId}-${target.id}`, kind: target.kind })
            throw error
          }
        }
        lease.assertExport()
        if (target.registrationUnknown) throw new CollaborationError('ASSET_RESULT_UNKNOWN', '素材登记结果未确认，请在素材库核对')
        if (!target.asset) {
          try { target.asset = await outputs.register(target.id, kind, target.upload, 'directorDeskTool') }
          catch (error) { target.registrationUnknown = isUncertain(error); throw error }
        }
        lease.assertExport()
        const current = snapshot()
        const receipt = target.asset.localExportReceipt
        if (current.writeProtocol === 'COLLAB' && (!receipt || !/^[A-Za-z0-9_-]{43}$/.test(receipt)))
          throw new CollaborationError('INVALID_PROTOCOL', '导演台产物保存凭证无效，请检查素材库')
        const operations = planDirectorExport(current, nodeId, {
          id: target.id, kind, url: target.upload.url, ...target.dimensions, mimeType: file.type, exportedAt: target.time,
          ...(current.writeProtocol === 'COLLAB' && { localExportReceipt: receipt }),
        }, target.project, lease.catalog())
        try {
          await lease.commit(operations)
        } catch (error) {
          if (isUncertain(error)) target.commitUnknown = true
          throw error
        }
      }
      await hash.finish(() => {
        marker.finish({ node: target.id, edge: `director-export-${nodeId}-${target.id}`, kind: target.kind })
        pending.delete(target.key)
      })
    })().finally(() => { target.publishing = undefined })
    return target.publishing
  }
}
