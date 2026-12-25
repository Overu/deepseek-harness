import { uploadFile } from '@/services/upload/uploadFile'
import { allCanvasItems } from './graph'
import { createBasicNode, editableTool, sizeMaterial, validateCanvasMaterialUrl, type ModelCatalog } from './nativeMedia'
import { canonicalJson, CollaborationError, decimal, type CanvasSnapshot, type EditorImageInput, type EditOperation } from './protocol'
import { registerMaterial, validateCanvasMedia } from './uploads'
import type { ToolLease } from './specialty'
import { CanvasAgentError } from '../../../src/shared/canvas-agent-protocol'

type LocalTool = 'poseTool' | 'imageEditorTool' | 'audioClipTool' | 'storyboardTool'
type Kind = 'image' | 'audio' | 'video'
type ExportRecord = { node: string; edge: string; input: string; file: string; phase: 'uploading' | 'registering' | 'ready' | 'committing'; url?: string }
const activeExports = new Set<string>()

async function withExportLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  if (!globalThis.navigator?.locks) throw new CollaborationError('INVALID_PROTOCOL', '当前环境不支持安全恢复导出，请更新客户端')
  return navigator.locks.request(key, { ifAvailable: true }, (lock) => {
    if (!lock) throw new CollaborationError('NODE_BUSY', '正在保存导出结果')
    return work()
  })
}

function exportInput(snapshot: CanvasSnapshot, id: string) {
  const { nodes, edges } = snapshot.graph
  const node = nodes.find(item => item.id === id)
  const incoming = edges.filter(edge => edge.target === id).map(edge => [edge, snapshot.edgeRevisions[edge.id],
    nodes.find(item => item.id === edge.source), snapshot.nodeRevisions[edge.source]])
  if (
    !node ||
    !snapshot.nodeRevisions[id] ||
    incoming.some(([, edgeRevision, source, sourceRevision]) => !edgeRevision || !source || !sourceRevision)
  )
    throw new CollaborationError('VERSION_CONFLICT', '工具输入已变化，请重新选择节点')
  return canonicalJson([node, snapshot.nodeRevisions[id], incoming])
}

async function exportFileDigest(file: File) {
  const bytes = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' || !reader.result ? reject(new Error('无法读取导出文件')) : resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return JSON.stringify([file.type, [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')])
}

function readExportRecord(raw: string): ExportRecord {
  const invalid = () => new CollaborationError('INVALID_PROTOCOL', '导出恢复记录损坏，请先核对素材库和画布')
  let value: unknown
  try { value = JSON.parse(raw) } catch (error) { if (error instanceof SyntaxError) throw invalid(); throw error }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  const record = value as Record<string, unknown>
  if (typeof record.node !== 'string' || typeof record.edge !== 'string' ||
    ![record.node, record.edge].every(id => /^[a-zA-Z0-9_-]{1,64}$/.test(id)) ||
    typeof record.input !== 'string' || !record.input || typeof record.file !== 'string' || !record.file ||
    !['uploading', 'registering', 'ready', 'committing'].includes(String(record.phase))) throw invalid()
  if (record.phase !== 'uploading' && typeof record.url !== 'string') throw invalid()
  if (typeof record.url === 'string') validateCanvasMaterialUrl(record.url)
  return record as ExportRecord
}

/** Read the same image inputs that the backend checks for image editor exports. */
export function localEditorImageInputs(snapshot: CanvasSnapshot, nodeId: string): EditorImageInput[] {
  const nodes = new Map(snapshot.graph.nodes.map(node => [node.id, node]))
  const seen = new Set<string>()
  const inputs: EditorImageInput[] = []
  for (const edge of snapshot.graph.edges) {
    if (edge.target !== nodeId || seen.has(edge.source)) continue
    const node = nodes.get(edge.source)
    const value = node?.data.value
    const revision = snapshot.edgeRevisions[edge.id]
    if (!node || typeof value !== 'string' || !value.trim() || !revision) continue
    const params = node.data.params
    const directorImage = node.type === 'directorDeskTool' && edge.sourceHandle === 'image_source' && !edge.id.startsWith('director-export-') &&
      !!params && typeof params === 'object' && !Array.isArray(params) && params.lastExportMediaType === 'image'
    if (node.type !== 'image' && !directorImage) continue
    seen.add(edge.source)
    inputs.push({ edgeId: edge.id, edgeRevision: revision, sourceNodeId: node.id, url: value })
  }
  return inputs
}

/** Plan the source preview, a media result and its edge as one command. */
export function planLocalToolExport(snapshot: CanvasSnapshot, id: string, url: string, catalog: ModelCatalog,
  ids: { node: string; edge: string }, pins: EditorImageInput[]): EditOperation[] {
  validateCanvasMaterialUrl(url)
  const node = editableTool(snapshot, id)
  if (node.type !== 'poseTool' && node.type !== 'imageEditorTool' && node.type !== 'audioClipTool' && node.type !== 'videoClipTool' && node.type !== 'storyboardTool')
    throw new CollaborationError('INVALID_ARGUMENT', '当前节点不支持本地导出')
  const revision = snapshot.nodeRevisions[id]
  if (!revision) throw new CollaborationError('VERSION_CONFLICT', '节点版本缺失，请重新读取')
  const { nodes, edges } = allCanvasItems(snapshot.graph)
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(ids.edge) || edges.some(edge => edge.id === ids.edge))
    throw new CollaborationError('INVALID_ARGUMENT', '输出连线编号无效')
  if (pins.length > 64) throw new CollaborationError('INVALID_ARGUMENT', '输入图片数量超过上限')
  const position = { ...node.position }
  const seen = new Set([node.id])
  let parent = node.parentId
  while (typeof parent === 'string' && parent) {
    if (seen.has(parent)) throw new CollaborationError('INVALID_ARGUMENT', '节点分组关系无效')
    seen.add(parent)
    const group = nodes.find(item => item.id === parent && item.type === 'group')
    if (!group) throw new CollaborationError('INVALID_ARGUMENT', '节点分组关系无效')
    position.x += group.position.x
    position.y += group.position.y
    parent = group.parentId
  }
  position.x += (typeof node.width === 'number' && Number.isFinite(node.width) && node.width > 0 ? node.width : 400) + 450
  const kind: Kind = node.type === 'audioClipTool' ? 'audio' : node.type === 'videoClipTool' ? 'video' : 'image'
  const child = createBasicNode(snapshot, { type: 'create', nodeType: kind, nodeId: ids.node,
    position, content: { type: 'media', url } }, catalog)
  if (child.type !== 'createNode') throw new CollaborationError('INVALID_PROTOCOL', '输出节点无效')
  return [child,
    { type: 'createEdge', edgeId: ids.edge, sourceNodeId: id, targetNodeId: child.nodeId,
      sourceHandle: `${kind}_source`, targetHandle: `${kind}_target`, extra: {} },
    { type: 'patchNode', nodeId: id, nodeRevision: revision,
      ...(node.type === 'imageEditorTool' && pins.length ? { editorImageInputs: pins } : {}),
      patch: node.type === 'storyboardTool' ? {} : { data: { value: url } }, removePaths: [] }]
}

/** Bind a local tool's uploaded output to its original editing lease and inputs. */
export function createLocalToolExport(lease: ToolLease, actorUserId: string, storage: Storage = window.localStorage) {
  lease.assertExport()
  const snapshot = lease.snapshot()
  decimal(actorUserId)
  if (actorUserId !== snapshot.actorUserId) throw new CollaborationError('READ_ONLY', '画布账号已变化，请重新打开编辑器')
  const node = editableTool(snapshot, lease.id)
  if (node.type !== 'poseTool' && node.type !== 'imageEditorTool' && node.type !== 'audioClipTool' && node.type !== 'storyboardTool')
    throw new CollaborationError('INVALID_ARGUMENT', '当前节点不支持本地导出')
  const type: LocalTool = node.type
  const kind: Kind = type === 'audioClipTool' ? 'audio' : 'image'
  const images = localEditorImageInputs(snapshot, lease.id)
  const pins = type === 'imageEditorTool' ? images : []
  if (pins.length > 64) throw new CollaborationError('INVALID_ARGUMENT', '输入图片数量超过上限')
  const key = 'canvas:local-tool-export:' + JSON.stringify([lease.environment, actorUserId, snapshot.canvasId, snapshot.ownerUserId, lease.id])
  let raw = storage.getItem(key)
  let busy = false
  let finished = false
  let unknown = false
  const check = () => {
    lease.assertExport()
    const current = lease.snapshot()
    if (current.actorUserId !== actorUserId || current.canvasId !== snapshot.canvasId || current.ownerUserId !== snapshot.ownerUserId ||
      editableTool(current, lease.id).type !== type) throw new CollaborationError('READ_ONLY', '画布账号或节点已变化，请重新打开编辑器')
    if (storage.getItem(key) !== raw) throw new CollaborationError('NODE_BUSY', '导出记录已变化，请重新打开编辑器')
    return true
  }
  const write = (value?: ExportRecord) => {
    if (storage.getItem(key) !== raw) throw new CollaborationError('NODE_BUSY', '导出记录已变化，请重新打开编辑器')
    const next = value ? JSON.stringify(value) : null
    if (next) storage.setItem(key, next)
    else storage.removeItem(key)
    raw = next
  }
  const isCurrent = () => { if (unknown || finished) return false; try { return check() } catch { return false } }
  return {
    images: images.map(input => input.url),
    isCurrent,
    get pending() { return raw !== null },
    async discard() {
      await withExportLock(key, async () => {
        check()
        if (busy || activeExports.has(key) || raw === null) throw new CollaborationError('NODE_BUSY', '导出记录已变化，请重新选择节点')
        write()
        finished = true
      })
    },
    recordActivity() { if (isCurrent()) lease.recordActivity() },
    async save(file: File): Promise<string> {
      return withExportLock(key, async () => {
        if (busy) throw new CollaborationError('NODE_BUSY', '正在保存导出结果')
        if (finished) throw new CollaborationError('READ_ONLY', '导出已完成，请重新打开编辑器')
        if (unknown) throw new CollaborationError('COMMAND_RESULT_UNKNOWN', '上次导出结果尚未确认，请在素材库和画布中核对')
        check()
        if (activeExports.has(key)) throw new CollaborationError('NODE_BUSY', '正在保存导出结果')
        activeExports.add(key)
        busy = true
        const controller = new AbortController()
        const dispose = lease.subscribe(() => { if (!isCurrent()) controller.abort() })
        try {
          lease.recordActivity()
          await validateCanvasMedia(kind, file)
          check()
          const digest = await exportFileDigest(file)
          check()
          let record: ExportRecord
          if (raw !== null) {
            record = readExportRecord(raw)
            if (record.file !== digest) throw new CollaborationError('VERSION_CONFLICT', '导出文件与待恢复结果不同，请先核对素材库与画布')
          } else {
            record = { node: crypto.randomUUID(), edge: crypto.randomUUID(), input: exportInput(lease.snapshot(), lease.id), file: digest, phase: 'uploading' }
            write(record)
            const uploaded = await uploadFile(file, { strategy: 'auto', actorUserId, canvasId: snapshot.canvasId, canvasOwnerId: snapshot.ownerUserId, signal: controller.signal })
            check()
            const url = validateCanvasMaterialUrl(uploaded.url)
            record = { ...record, phase: 'registering', url }
            write(record)
            await registerMaterial(snapshot.canvasId, actorUserId, record.node, kind, uploaded, check, controller.signal, type)
            check()
            record = { ...record, phase: 'ready' }
            write(record)
          }
          if (record.phase === 'uploading' || record.phase === 'registering')
            throw new CollaborationError('COMMAND_RESULT_UNKNOWN', '上传或登记结果尚未确认，请先核对素材库和画布')
          const url = record.url!
          const { nodes, edges } = allCanvasItems(lease.snapshot().graph)
          const child = nodes.find(item => item.id === record.node)
          const edge = edges.find(item => item.id === record.edge)
          if (child || edge) {
            if (child?.type !== kind || child.data.value !== url || edge?.source !== lease.id || edge.target !== record.node ||
            edge.sourceHandle !== `${kind}_source` || edge.targetHandle !== `${kind}_target` ||
            (type !== 'storyboardTool' && nodes.find(item => item.id === lease.id)?.data.value !== url))
              throw new CollaborationError('VERSION_CONFLICT', '原导出结果已变化，请在画布中核对')
            write()
            finished = true
            return url
          }
          if (record.phase === 'committing') throw new CollaborationError('COMMAND_RESULT_UNKNOWN', '画布提交结果尚未确认，请等待同步并核对')
          if (exportInput(lease.snapshot(), lease.id) !== record.input)
            throw new CollaborationError('VERSION_CONFLICT', '工具输入已变化，请先核对素材库与画布')
          const operations = planLocalToolExport(lease.snapshot(), lease.id, url, lease.catalog(), record, pins)
          await sizeMaterial(operations[0])
          check()
          if (exportInput(lease.snapshot(), lease.id) !== record.input)
            throw new CollaborationError('VERSION_CONFLICT', '工具输入已变化，请先核对素材库与画布')
          if (operations[0].type !== 'createNode') throw new CollaborationError('INVALID_PROTOCOL', '输出节点无效')
          operations[0].data.type = 'tool'
          write({ ...record, phase: 'committing' })
          try { await lease.commit(operations) }
          catch (error) {
            if (error instanceof CollaborationError && !error.retryable && error.code !== 'COMMAND_RESULT_UNKNOWN' ||
              error instanceof CanvasAgentError && error.code !== 'SUBMISSION_UNKNOWN') write(record)
            throw error
          }
          write()
          finished = true
          return url
        } catch (error) {
          if (raw !== null && !(error instanceof CollaborationError && ['VERSION_CONFLICT', 'NODE_BUSY'].includes(error.code))) {
            unknown = true
            throw new CollaborationError('COMMAND_RESULT_UNKNOWN', '导出未完成或结果未确认，请先核对素材库和画布')
          }
          throw error
        } finally {
          dispose()
          busy = false
          activeExports.delete(key)
        }
      })
    },
  }
}
