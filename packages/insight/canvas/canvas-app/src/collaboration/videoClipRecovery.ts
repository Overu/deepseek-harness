import { uploadFile } from '@/services/upload/uploadFile'
import util from '@/components/canvasFlow/utils/util'
import { planLocalToolExport } from './localToolExport'
import { editableTool, sizeMaterial, validateCanvasMaterialUrl } from './nativeMedia'
import { canonicalJson, CollaborationError, decimal, type CanvasSnapshot } from './protocol'
import type { ToolLease } from './specialty'
import { registerMaterial, validateCanvasMedia } from './uploads'

type ExportRecord = {
  node: string
  edge: string
  input: string
} & ({ phase: 'uploading' } | { phase: 'registering' | 'ready'; url: string })

const busy = () => new CollaborationError('NODE_BUSY', '导出记录已变化，请重新选择节点')
const changed = () => new CollaborationError('VERSION_CONFLICT', '视频或裁切范围已变化，请先核对素材库与画布')
const uncertain = () => new CollaborationError('COMMAND_RESULT_UNKNOWN', '上传或登记结果未确认，请先核对素材库与画布，避免重复上传')
const active = new Set<string>()

function readRecord(raw: string): ExportRecord {
  const invalid = new CollaborationError('INVALID_PROTOCOL', '裁切恢复记录损坏，请核对素材库与画布后放弃恢复')
  let data: unknown
  try { data = JSON.parse(raw) } catch (error) {
    if (error instanceof SyntaxError) throw invalid
    throw error
  }
  if (!data || typeof data !== 'object') throw invalid
  const { node, edge, input, phase, url } = data as Record<string, unknown>
  if (typeof node !== 'string' || typeof edge !== 'string' || ![node, edge].every(id => /^[a-zA-Z0-9_-]{1,64}$/.test(id)) ||
    typeof input !== 'string' || !input) throw invalid
  if (phase === 'uploading') return { node, edge, input, phase }
  if ((phase === 'registering' || phase === 'ready') && typeof url === 'string')
    return { node, edge, input, phase, url: validateCanvasMaterialUrl(url) }
  throw invalid
}

function clipInput(snapshot: CanvasSnapshot, id: string) {
  const tool = editableTool(snapshot, id)
  const { nodes, edges } = snapshot.graph
  const videos = util.getSourceMap(nodes, edges, id).videos
  const edge = edges.find(item => item.id === videos[0]?.edgeId && item.target === id)
  const params = tool.data.params
  if (tool.type !== 'videoClipTool' || videos.length !== 1 || !edge || typeof videos[0].value !== 'string' ||
      !params || typeof params !== 'object' || Array.isArray(params)) throw changed()
  const start = params.videoStartSecond, end = params.videoEndSecond
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end) ||
    start < 0 ||
    end <= start ||
    !snapshot.nodeRevisions[id] ||
    !snapshot.nodeRevisions[edge.source] ||
    !snapshot.edgeRevisions[edge.id]
  )
    throw changed()
  const source = validateCanvasMaterialUrl(videos[0].value)
  return { source, start, end, signature: canonicalJson([id, snapshot.nodeRevisions[id], source, start, end,
    edge.id, snapshot.edgeRevisions[edge.id], edge.source, snapshot.nodeRevisions[edge.source]]) }
}

/** Only a confirmed material registration can resume at the graph commit after a restart. */
export function createVideoClipExport(lease: ToolLease, actorUserId: string, storage: Storage) {
  lease.assertExport()
  const { canvasId, ownerUserId } = lease.snapshot()
  const id = lease.id
  decimal(actorUserId)
  const key = 'canvas:video-clip:' + JSON.stringify([lease.environment, actorUserId, canvasId, id])
  let raw = storage.getItem(key)
  let finished = false
  const check = () => {
    lease.assertExport()
    const snapshot = lease.snapshot()
    if (finished || snapshot.actorUserId !== actorUserId || snapshot.canvasId !== canvasId || snapshot.ownerUserId !== ownerUserId ||
        editableTool(snapshot, id).type !== 'videoClipTool') throw changed()
    if (storage.getItem(key) !== raw) throw busy()
    return true
  }
  check()
  const isCurrent = () => { try { return check() } catch { return false } }
  const write = (record?: ExportRecord) => {
    if (storage.getItem(key) !== raw) throw busy()
    const next = record ? JSON.stringify(record) : null
    if (next) storage.setItem(key, next)
    else storage.removeItem(key)
    raw = next
  }
  const claim = () => {
    check()
    if (active.has(key)) throw busy()
    active.add(key)
  }
  const publish = async (record: ExportRecord) => {
    check()
    if (record.phase !== 'ready') throw uncertain()
    const { graph } = lease.snapshot()
    const child = graph.nodes.find(node => node.id === record.node)
    const edge = graph.edges.find(item => item.id === record.edge)
    if (child || edge) {
      if (child?.type !== 'video' || child.data.value !== record.url || edge?.source !== id || edge.target !== record.node ||
        edge.sourceHandle !== 'video_source' || edge.targetHandle !== 'video_target' ||
        graph.nodes.find(node => node.id === id)?.data.value !== record.url) throw changed()
    } else {
      if (clipInput(lease.snapshot(), id).signature !== record.input) throw changed()
      const operations = planLocalToolExport(lease.snapshot(), id, record.url, lease.catalog(), record, [])
      await sizeMaterial(operations[0])
      check()
      if (operations[0].type !== 'createNode' || clipInput(lease.snapshot(), id).signature !== record.input) throw changed()
      operations[0].data.type = 'tool'
      await lease.commit(operations)
    }
    write()
    finished = true
    return record.url
  }
  return {
    get pending() { return raw !== null },
    isCurrent,
    matches(source: string, start: number, end: number) {
      check()
      const input = clipInput(lease.snapshot(), id)
      return source === input.source && start === input.start && end === input.end
    },
    recordActivity() { if (isCurrent()) lease.recordActivity() },
    discard() {
      check()
      if (active.has(key) || raw === null) throw busy()
      write()
      finished = true
    },
    async resume() {
      claim()
      try {
        if (raw === null) throw busy()
        return await publish(readRecord(raw))
      } finally { active.delete(key) }
    },
    async save(file: File) {
      claim()
      try {
        if (raw !== null) throw busy()
        lease.recordActivity()
        const input = clipInput(lease.snapshot(), id).signature
        await validateCanvasMedia('video', file)
        check()
        if (clipInput(lease.snapshot(), id).signature !== input) throw changed()
        const ids = { node: crypto.randomUUID(), edge: crypto.randomUUID(), input }
        const controller = new AbortController()
        const dispose = lease.subscribe(() => { if (!isCurrent()) controller.abort() })
        let ready: ExportRecord
        try {
          write({ ...ids, phase: 'uploading' })
          const uploaded = await uploadFile(file, { strategy: 'auto', actorUserId, canvasId, canvasOwnerId: ownerUserId, signal: controller.signal })
          check()
          const url = validateCanvasMaterialUrl(uploaded.url)
          write({ ...ids, phase: 'registering', url })
          await registerMaterial(canvasId, actorUserId, ids.node, 'video', uploaded, check, controller.signal, 'videoClipTool')
          ready = { ...ids, phase: 'ready', url }
          write(ready)
        } catch (error) {
          if (raw !== null) throw uncertain()
          throw error
        } finally { dispose() }
        return await publish(ready)
      } finally { active.delete(key) }
    },
  }
}
