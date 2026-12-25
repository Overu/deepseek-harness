import { trackToolResults, type ToolResident } from './toolRecovery'
import type { Edge, Node } from '@xyflow/react'
import util from '@/components/canvasFlow/utils/util'
import toolUtil from '@/components/canvasFlow/utils/toolUtil'
import { assignNodeTitles } from '@/components/canvasFlow/utils/nodeNaming'
import { buildStoryboardBatchPayload, findSelectedRowsMissingText, layoutStoryboardBatchNodes, resolveBatchModelType, rowHasImage } from '@/components/canvasFlow/customNode/tool/storyboard/storyboardBatchGenerate'
import { createStoryboardGenTitle, createStoryboardGroupTitle, createStoryboardRefTitle, getNextStoryboardGroupIndex, resolveStoryboardScriptTitle } from '@/components/canvasFlow/customNode/tool/storyboard/storyboardBatchNaming'
import { normalizeStoryboardGenCount } from '@/components/canvasFlow/customNode/tool/storyboard/types'
import { readStoryboardTable } from './toolTable'
import { createBasicNode, validateCanvasMaterialUrl } from './nativeMedia'
import { allCanvasItems } from './graph'
import { absoluteNodePosition } from './groupActions'
import { conflict } from './nativeGraph'
import { canonicalJson, CollaborationError, MAX_CANVAS_COMMAND_OPERATIONS, type CanvasSnapshot, type EditOperation, type JsonObject } from './protocol'
import { toolPending, type CanvasToolRuns, type ToolQuote, type ToolRecord } from './toolRuns'
import type { NativeToolSession, NativeToolState } from './nativeToolRun'
import type { ToolLease } from './specialty'

export interface StoryboardSelection { rows: number[]; params: JsonObject }
/** Freeze the selected rows in column order, retaining the baseline task payload. */
export function storyboardInput(snapshot: CanvasSnapshot, id: string, selection: StoryboardSelection, childNodeIds: string[]) {
  const node = snapshot.graph.nodes.find(item => item.id === id && item.type === 'storyboardTool')
  const table = node && readStoryboardTable(node.data.table)
  const rows = selection.rows
  if (!node || !table || !Array.isArray(rows) || !rows.length ||
      new Set(rows).size !== rows.length || rows.some(index => !Number.isSafeInteger(index) || index < 0 || index >= table.data.length) ||
    childNodeIds.length !== rows.length ||
    new Set(childNodeIds).size !== rows.length ||
    childNodeIds.some(value => !/^[A-Za-z0-9_-]{1,64}$/.test(value)) ||
      findSelectedRowsMissingText(table, rows).length || typeof selection.params.model !== 'string' || !selection.params.model)
    throw new CollaborationError('INVALID_ARGUMENT', '请选择有效的分镜行、提示词和模型')
  const fields = new Set(table.columns.map(column => column.field))
  if (rows.some(index => Object.entries(table.data[index]).some(([field, cell]) =>
    !fields.has(field) || Object.keys(cell).some(key => key !== 'type' && key !== 'value'))))
    throw new CollaborationError('INVALID_ARGUMENT', '分镜包含当前版本无法处理的字段')
  const perRow = rows.map(index => Object.values(table.data[index]).filter(cell => cell.type === 'image' && cell.value.trim()).length)
  const references = perRow.reduce((total, count) => total + count, 0)
  const estimate = rows.length + references + perRow.reduce((total, count) => total + (count ? count * 2 : 1), 0) +
    Number(rows.length + references >= 2) + 1
  if (estimate > MAX_CANVAS_COMMAND_OPERATIONS) throw new CollaborationError('INVALID_ARGUMENT', '本次分镜超过画布操作上限')
  for (const index of rows) for (const cell of Object.values(table.data[index])) {
    if (cell.type === 'image' && cell.value.trim()) validateCanvasMaterialUrl(cell.value)
  }
  const params = node.data.params && typeof node.data.params === 'object' && !Array.isArray(node.data.params) ? node.data.params : {}
  if (!params.storyboardParams || typeof params.storyboardParams !== 'object' || Array.isArray(params.storyboardParams) ||
    canonicalJson(params.storyboardParams) !== canonicalJson(selection.params))
    throw new CollaborationError('VERSION_CONFLICT', '分镜参数已变化，请重新试算')
  if (params.mode != null && params.mode !== 'custom' && params.mode !== 'gen_script' && params.mode !== 'video_understand')
    throw new CollaborationError('INVALID_ARGUMENT', '分镜表格来源不受支持，请在基线画布核对')
  const mode = params.mode === 'gen_script' || params.mode === 'video_understand' ? params.mode : 'custom'
  const payload = buildStoryboardBatchPayload({ canvasId: snapshot.canvasId, nodeId: id, table, tableSource: mode,
    selectedRowIndexes: [...rows].sort((a, b) => a - b), storyboardParams: structuredClone(selection.params), childNodeIds })
  return { type: payload.type, nodeId: id, data: JSON.parse(JSON.stringify(payload.data)) as JsonObject }
}

/** Create the baseline row layout, including image references and the generated group. */
export function planStoryboardOutputs(lease: ToolLease, selection: StoryboardSelection, ids: string[]): EditOperation[] {
  const snapshot = lease.snapshot()
  const source = snapshot.graph.nodes.find(node => node.id === lease.id && node.type === 'storyboardTool')
  const table = source && readStoryboardTable(source.data.table)
  if (!source || !table) throw conflict()
  const lookup = new Map(allCanvasItems(snapshot.graph).nodes.map(node => [node.id, node]))
  const position = absoluteNodePosition(source, id => lookup.get(id) ?? (() => { throw conflict() })())
  const title = resolveStoryboardScriptTitle(source.data.title)
  const rows = [...selection.rows].sort((a, b) => a - b)
  const staged: CanvasSnapshot = { ...snapshot, graph: { ...snapshot.graph, nodes: [...snapshot.graph.nodes] } }
  const creates: Extract<EditOperation, { type: 'createNode' }>[] = []
  const make = (id: string, position: { x: number; y: number }, title: string, url?: string, imageMode?: string): Node => {
    const op = createBasicNode(staged, { type: 'create', nodeType: 'image', nodeId: id, position,
      ...(url && { content: { type: 'media' as const, url } }) }, lease.catalog())
    if (op.type !== 'createNode') throw conflict()
    const desired: Node = { id, type: 'image', position, data: { ...op.data, title } }
    const [named] = assignNodeTitles({ existingNodes: allCanvasItems(staged.graph).nodes as Node[], nodesToAdd: [desired], mode: 'auto' })
    op.data.title = String(named.data.title)
    if (!url) op.data.params = { ...normalizeStoryboardGenCount(selection.params), modelType: imageMode ?? 'text_to_image', prompt: '' }
    staged.graph.nodes.push({ id, type: 'image', position, data: op.data })
    creates.push(op)
    return { ...desired, data: op.data, measured: { width: 400, height: 400 } }
  }
  const gens = rows.map((row, i) => make(ids[i], { x: 0, y: 0 }, createStoryboardGenTitle(title, row + 1),
    undefined, resolveBatchModelType(rowHasImage(table.data[row]))))
  const edge = (source: string, target: string): Edge => ({ id: crypto.randomUUID(), source, target, sourceHandle: 'image_source', targetHandle: 'image_target' })
  const layout = layoutStoryboardBatchNodes({ toolNode: { ...source, position } as Node,
    toolNodeWidth: Math.max(typeof source.width === 'number' ? source.width : 0, 80 + table.columns.reduce((sum, col) => sum + col.width, 0)),
    selectedRows: rows.map(index => table.data[index]), shotNumbers: rows.map(index => index + 1), genNodes: gens,
    createUploadNode: (url, pos, meta) =>
      make(crypto.randomUUID(), pos, createStoryboardRefTitle(title, meta.shotNumber, meta.refIndex), url),
    createToolToChildEdge: child => edge(source.id, child), createUploadToGenEdge: edge })
  if (layout.allNodes.length >= 2) {
    const group = util.creatGroupNode(toolUtil.getNodesRange(layout.allNodes))
    const groupTitle = createStoryboardGroupTitle(title, getNextStoryboardGroupIndex(snapshot.graph.nodes as Node[], title))
    const [named] = assignNodeTitles({ existingNodes: snapshot.graph.nodes as Node[], nodesToAdd: [{ ...group, data: { ...group.data, title: groupTitle } }], mode: 'auto' })
    const style = group.style as { width: number; height: number }
    creates.unshift({ type: 'createNode', nodeId: group.id, nodeType: 'group', position: group.position,
      data: { title: String(named.data.title) }, extra: { style: { width: style.width, height: style.height } } })
    for (const node of layout.allNodes) {
      const op = creates.find(item => item.nodeId === node.id)!
      op.position = { x: node.position.x - group.position.x, y: node.position.y - group.position.y }
      op.extra = { ...op.extra, parentId: group.id, extent: 'parent' }
    }
  } else {
    const op = creates.find(item => item.nodeId === layout.allNodes[0]?.id)
    if (!op) throw conflict()
    op.position = layout.allNodes[0].position
  }
  const edges: EditOperation[] = layout.allEdges.map(item => ({ type: 'createEdge', edgeId: item.id, sourceNodeId: item.source,
    targetNodeId: item.target, sourceHandle: item.sourceHandle ?? null, targetHandle: item.targetHandle ?? null, extra: {} }))
  if (creates.length + edges.length + 1 > MAX_CANVAS_COMMAND_OPERATIONS) throw new CollaborationError('INVALID_ARGUMENT', '本次分镜超过画布操作上限')
  return [...creates, ...edges]
}

/** Keep pending storyboard tasks in the resident service after the panel closes. */
export function createStoryboardRuns(api: CanvasToolRuns | undefined, resident: ToolResident) {
  const submitting = new Set<string>()
  const records = () => api?.records().filter(record => record.intent.payload.type === 'STORYBOARD_BATCH_GENERATE') ?? []
  const refresh = trackToolResults(api, resident, records, submitting)
  function open(lease: ToolLease, selection: StoryboardSelection): NativeToolSession {
    if (!api) throw new CollaborationError('READ_ONLY', '当前连接不支持分镜任务')
    const manager = api, id = lease.id, frozen = structuredClone(selection)
    frozen.rows.sort((a, b) => a - b)
    const ids = frozen.rows.map(() => crypto.randomUUID())
    const input = () => storyboardInput(lease.snapshot(), id, frozen, ids)
    const original = canonicalJson(input())
    let closed = false, approved: ToolQuote | undefined, cached: NativeToolState | undefined
    const check = (version: string) => {
      if (closed) throw conflict()
      lease.assertActive()
      if (
        !lease.snapshot().permissions.canExecute ||
        lease.snapshot().collaborationVersion !== version ||
        canonicalJson(input()) !== original
      )
        throw conflict()
    }
    const busy = () => submitting.has(id) || records().some(record => record.intent.payload.nodeId === id && toolPending(record))
    const state = () => {
      try {
        const version = lease.snapshot().collaborationVersion
        check(version)
        const next = { active: true, canExecute: !busy(), version }
        if (!cached || JSON.stringify(cached) !== JSON.stringify(next)) cached = next
      } catch { if (!cached || cached.active) cached = { active: false, canExecute: false, version: '', status: '编辑权已变化，请重新选择节点' } }
      return cached
    }
    return {
      getState: state, subscribe: lease.subscribe, reportError: lease.reportError,
      recordActivity: () => { if (!closed) lease.recordActivity() },
      async quote() {
        const version = lease.snapshot().collaborationVersion
        approved = undefined; check(version)
        if (busy()) throw conflict()
        const quote = await manager.quote({ ...input(), expectedCanvasVersion: version })
        check(version); approved = structuredClone(quote); return quote
      },
      async submit(quote) {
        if (!approved?.can_submit || canonicalJson(quote) !== canonicalJson(approved) || busy()) throw conflict()
        const limit = approved; approved = undefined; check(limit.canvas_version)
        const operations = planStoryboardOutputs(lease, frozen, ids)
        let record: ToolRecord | undefined, outputVersion: string | undefined
        submitting.add(id)
        try {
          await lease.commit(operations)
          const snapshot = lease.snapshot(), version = snapshot.collaborationVersion
          outputVersion = version
          const created = operations.filter(op => op.type === 'createNode').map(op => op.nodeId)
          const links = operations.filter(op => op.type === 'createEdge')
          if (created.some(nodeId => !snapshot.graph.nodes.some(node => node.id === nodeId)) ||
            links.some(op => !snapshot.graph.edges.some(edge => edge.id === op.edgeId)) ||
            canonicalJson(input()) !== original
          )
            throw conflict()
          const locked = [id, ...created, ...snapshot.graph.edges.filter(edge => edge.target === id).map(edge => edge.source)]
          await lease.execute([...new Set(locked)], () => check(version), async (verify) => {
            verify()
            const payload = { ...input(), expectedCanvasVersion: version }
            const final = await manager.quote(payload)
            verify()
            if (
              !final.can_submit ||
                final.billing_account_id !== limit.billing_account_id ||
                final.discounted_points > limit.discounted_points
            )
              throw new CollaborationError('PRICE_CHANGED', '费用或付款账号已变化，请重新试算')
            record = await manager.prepare(payload, final)
            const accepted = await manager.send(record, lease.session, verify)
            if (!accepted.accepted) throw conflict()
          })
          await resident.recover(); resident.balance()
        } catch (error) {
          const settled = record && await manager.resolve(record, true).catch(() => null)
          if (settled?.accepted) { await resident.recover(); resident.balance(); return }
          const snapshot = lease.snapshot()
          const created = operations.filter(op => op.type === 'createNode')
          const links = operations.filter(op => op.type === 'createEdge')
          if ((!record || settled?.cancelled) && outputVersion && snapshot.collaborationVersion === outputVersion &&
              created.every(op => snapshot.nodeRevisions[op.nodeId] === '0') &&
              links.every(op => snapshot.edgeRevisions[op.edgeId] === '0')) {
            const remaining = new Set(links.map(edge => edge.edgeId))
            const deletions: EditOperation[] = created.slice().reverse().map((op) => {
              const incident = links.filter(
                edge =>
                  remaining.has(edge.edgeId) && (edge.sourceNodeId === op.nodeId || edge.targetNodeId === op.nodeId),
              )
              incident.forEach(edge => remaining.delete(edge.edgeId))
              return { type: 'deleteNode', nodeId: op.nodeId, nodeRevision: '0',
                expectedEdgeRevisions: Object.fromEntries(incident.map(edge => [edge.edgeId, snapshot.edgeRevisions[edge.edgeId]])) }
            })
            await lease.commit(deletions)
          }
          throw error
        } finally { submitting.delete(id); resident.notify() }
      },
      refresh,
      async close() { closed = true; approved = undefined },
    }
  }
  return { open, refresh }
}
