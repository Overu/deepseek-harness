import type { Node } from '@xyflow/react'
import util from '@/components/canvasFlow/utils/util'
import { assignNodeTitles } from '@/components/canvasFlow/utils/nodeNaming'
import { allCanvasItems } from '../graph'
import { validateCanvasMaterialUrl, type ModelCatalog } from '../nativeMedia'
import { canonicalJson, CollaborationError, type CanvasNode, type CanvasSnapshot, type EditOperation, type Json, type JsonObject } from '../protocol'
import type { DirectorDeskMediaKind } from './media'
import type { DirectorDeskProject } from './types'

export type DirectorOutput = {
  id: string
  url: string
  kind: DirectorDeskMediaKind
  mimeType: string
  exportedAt: string
  localExportReceipt?: string
  width: number
  height: number
}

const json = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json
const object = (value: Json | undefined): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value)
function removedFields(previous: Json | undefined, next: Json, path: string): string[] {
  if (!object(previous) || !object(next)) return []
  return Object.entries(previous).flatMap(([key, value]) => {
    const field = path + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1')
    return Object.hasOwn(next, key) ? removedFields(value, next[key], field) : [field]
  })
}
function writableSource(snapshot: CanvasSnapshot, id: string): { node: CanvasNode; revision: string } {
  const node = snapshot.graph.nodes.find(item => item.id === id)
  const revision = snapshot.nodeRevisions[id]
  if (!node || node.type !== 'directorDeskTool' || node.editable === false || node.data.type === 'tool' || !revision)
    throw new CollaborationError('READ_ONLY', '导演台节点不可编辑，请重新读取画布')
  return { node, revision }
}
function projectData(node: CanvasNode, project: DirectorDeskProject) {
  const next = json(project)
  if (!object(next) || !object(next.document)) throw new CollaborationError('INVALID_ARGUMENT', '导演台工程无效')
  const params = node.data.params
  const previous = object(params) ? params.directorProject : undefined
  return { project: next, previous, removePaths: removedFields(previous, next, '/data/params/directorProject') }
}

/** Plan the baseline scene document patch at the confirmed node revision. */
export function planDirectorProject(snapshot: CanvasSnapshot, id: string, project: DirectorDeskProject): EditOperation[] {
  const { node, revision } = writableSource(snapshot, id)
  const next = projectData(node, project)
  if (next.previous !== undefined && canonicalJson(next.previous) === canonicalJson(next.project)) return []
  return [{ type: 'patchNode', nodeId: id, nodeRevision: revision,
    patch: { data: { params: { directorProject: next.project } } }, removePaths: next.removePaths }]
}

/** Build the source patch, media result and edge for one registered local export. */
export function planDirectorExport(
  snapshot: CanvasSnapshot,
  id: string,
  output: DirectorOutput,
  project: DirectorDeskProject,
  catalog: ModelCatalog,
): EditOperation[] {
  const { node: source, revision } = writableSource(snapshot, id)
  const { nodes, edges } = allCanvasItems(snapshot.graph)
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(output.id) || (snapshot.writeProtocol === 'COLLAB' && !output.localExportReceipt) ||
      !Number.isFinite(output.width) || output.width <= 0 || !Number.isFinite(output.height) || output.height <= 0 ||
      !['image', 'video'].includes(output.kind) ||
      output.mimeType !== (output.kind === 'image' ? 'image/png' : 'video/mp4'))
    throw new CollaborationError('INVALID_ARGUMENT', '导演台导出参数无效')
  validateCanvasMaterialUrl(output.url)
  const edgeId = `director-export-${id}-${output.id}`
  const existing = nodes.find(node => node.id === output.id)
  const existingEdge = edges.find(edge => edge.id === edgeId)
  if (existing || existingEdge) {
    if (existing?.type === output.kind && existing.data.value === output.url && existingEdge?.source === id &&
        existingEdge.target === output.id && existingEdge.sourceHandle === `${output.kind}_source` &&
        existingEdge.targetHandle === `${output.kind}_target`) return []
    throw new CollaborationError('VERSION_CONFLICT', '原导出产物或连线已变化，请在画布中核对')
  }
  const template = util.createNode(catalog.modelsMap, { type: output.kind, position: { x: 0, y: 0 },
    width: output.width, height: output.height, measured: { width: output.width, height: output.height } }, catalog.modelNodePermission)
  template.id = output.id
  const sourceWidth = typeof source.width === 'number' ? source.width : 400
  const position = { x: source.position.x + sourceWidth + 120, y: source.position.y }
  const siblings = nodes.filter(node => node.parentId === source.parentId)
  while (siblings.some((node) => {
    const width = typeof node.width === 'number' ? node.width : 400
    const height = typeof node.height === 'number' ? node.height : 300
    return position.x < node.position.x + width + 24 && position.x + output.width + 24 > node.position.x &&
      position.y < node.position.y + height + 24 && position.y + output.height + 24 > node.position.y
  })) position.y += output.height + 48
  const result: Node = { ...template, position, parentId: typeof source.parentId === 'string' ? source.parentId : undefined,
    data: { ...util.buildMediaToolOutputNodeData(template.data, output.url), directorDeskSourceId: id,
      title: template.data.title, product: [{ value: output.url }], taskInfo: { status: 'success' },
      dimensionMeta: { sourceValue: output.url, status: 'valid', mode: 'auto' } } }
  const edge = util.dealEdge({ id: edgeId, source: id, target: output.id,
    sourceHandle: `${output.kind}_source`, targetHandle: `${output.kind}_target` })
  const [named] = assignNodeTitles({ existingNodes: nodes.map(node => node as Node), existingEdges: edges,
    nodesToAdd: [result], edgesToAdd: [edge], mode: 'auto' })
  const projectChange = projectData(source, project)
  const extra: JsonObject = { width: output.width, height: output.height, measured: { width: output.width, height: output.height } }
  if (result.parentId) extra.parentId = result.parentId
  const data: JsonObject = {}
  const namedData: Record<string, unknown> = named.data
  for (const field of ['title', 'params', 'value', 'titleStyle', 'dimensionMeta', 'type']) {
    if (namedData[field] !== undefined && namedData[field] !== null) data[field] = json(namedData[field])
  }
  return [
    { type: 'createNode', nodeId: output.id, nodeType: output.kind, position, data, extra },
    { type: 'createEdge', edgeId, sourceNodeId: id, targetNodeId: output.id,
      sourceHandle: edge.sourceHandle ?? null, targetHandle: edge.targetHandle ?? null, extra: { className: edge.className ?? '' } },
    { type: 'patchNode', nodeId: id, nodeRevision: revision,
      ...(snapshot.writeProtocol === 'COLLAB' && { localExportReceipt: output.localExportReceipt }),
      patch: { width: output.width, height: output.height, measured: { width: output.width, height: output.height },
        data: { value: output.url, params: { directorProject: projectChange.project, lastExportMediaType: output.kind,
          lastExportMimeType: output.mimeType,
          lastExportAt: output.exportedAt,
          directorResultNodeId: output.id,
          directorMediaSized: true,
        },
        },
      },
      removePaths: projectChange.removePaths },
  ]
}
