import { useEffect, useMemo, useState } from 'react'
import { NodeToolbar, Position, useReactFlow, type Node } from '@xyflow/react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import setting from '../../../settings/setting'
import { useFlowStore } from '@/store/flowStore'
import { creareDefaultParamsV2 } from '../../../utils/mediaNodeModelUtil'
import StoryboardGenerateParamBar from './StoryboardGenerateParamBar'
import { findSelectedRowsMissingText, selectedRowsHaveImage } from './storyboardBatchGenerate'
import { NativeToolRunControl } from '../../../../../../../src/collaboration/NativeToolRunControl'
import type { CollaborationView } from '../../../../../../../src/collaboration/view'
import { readStoryboardTable } from '../../../../../../../src/collaboration/toolTable'
import { canonicalJson, type JsonObject } from '../../../../../../../src/collaboration/protocol'
import { getCanvasViewBinding } from '../../../../../../../src/canvas-service-binding'
import StoryboardNodeOperation from './StoryboardNodeOperation'
import StoryboardTable from './StoryboardTable'
import { CollaborativeStoryboardPrompt } from './CollaborativeStoryboardPrompt'
import { StoryboardMaterialDialog, type StoryboardMaterialSelection } from './StoryboardMaterialDialog'
import { exportTableToExcel } from './excelExport'
import { canComposeStoryboardGrid, composeStoryboardGridToFile } from './composeGrid'
import { collaborationMessage } from '../../../../../../../src/collaboration/error-message'
import { LocalExportRecoveryNotice } from '../../../../../../../src/collaboration/LocalExportRecoveryNotice'
import { applyUniformCellSize, computeCellSizeFromAspectRatio } from './tableSizeAdjust'
import { DEFAULT_CELL_SIZE, STORYBOARD_ASPECT_RATIOS, type StoryboardAspectRatio, type TableProtocol } from './types'

interface Props {
  node: Node
  editable: boolean
  heldByOther?: boolean
  change(patch: JsonObject): void
  view?: CollaborationView
}

type PendingShrink = { dimension: 'rows' | 'cols'; count: number }

/** The native table replaces individual cells and rows while editing. */
export function supportsStoryboardEditing(table: TableProtocol): boolean {
  const fields = new Set(table.columns.map(column => column.field))
  return table.data.every(row => Object.entries(row).every(([field, cell]) => fields.has(field) &&
    Object.keys(cell).every(key => key === 'type' || key === 'value')))
}

/** Collaborative node body using the baseline table without personal-canvas task handlers. */
export function CollaborativeStoryboardTool({ node, editable, heldByOther = false, change, view }: Props) {
  const [editing, setEditing] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [pending, setPending] = useState<PendingShrink>()
  const [revert, setRevert] = useState<{ dimension: 'rows' | 'cols'; value: number; token: number }>()
  const [message, setMessage] = useState('')
  const [generateMode, setGenerateMode] = useState(false)
  const [rows, setRows] = useState<number[]>([])
  const [material, setMaterial] = useState<StoryboardMaterialSelection>()
  const [composing, setComposing] = useState(false)
  const [recovery, setRecovery] = useState<Awaited<ReturnType<NonNullable<CollaborationView['editors']>['storyboardExport']>>>()
  const reactFlow = useReactFlow()
  const modelsMap = useFlowStore(state => state.modelsMap)
  const modelNodePermission = useFlowStore(state => state.modelNodePermission)
  const table = useMemo(() => readStoryboardTable(node.data.table ?? setting.defaultStoryboardTable), [node.data.table])
  const params = node.data.params && typeof node.data.params === 'object' && !Array.isArray(node.data.params) ? node.data.params : {}
  const savedRatio = 'aspectRatio' in params && typeof params.aspectRatio === 'string' ? params.aspectRatio : 'custom'
  const ratio: StoryboardAspectRatio = STORYBOARD_ASPECT_RATIOS.find(item => item === savedRatio) ?? 'custom'
  const safe = !!table && supportsStoryboardEditing(table)
  const interactive = editable && safe && editing
  const size = ratio === 'custom' ? { width: DEFAULT_CELL_SIZE, height: DEFAULT_CELL_SIZE } : computeCellSizeFromAspectRatio(ratio)
  const savedParams = 'storyboardParams' in params ? params.storyboardParams : undefined
  const batchParams = savedParams && typeof savedParams === 'object' && !Array.isArray(savedParams) ? savedParams as JsonObject : {}
  useEffect(() => { if (!node.selected) { setGenerateMode(false); setRows([]) } }, [node.selected])

  if (!table) return <p role='alert' className='rounded-2xl bg-[#262626] p-4 text-white'>分镜表格格式不可显示，请在基线画布核对</p>

  const submit = (next: TableProtocol, aspectRatio?: StoryboardAspectRatio) => {
    if (!editable || !safe) return
    change({ table: JSON.parse(JSON.stringify(next)) as JsonObject, ...(aspectRatio && { aspectRatio }) })
  }
  const resize = (dimension: 'rows' | 'cols', count: number, confirmed = false): boolean => {
    if (!editable || !safe || count < 1 || count > 99) return true
    const current = dimension === 'rows' ? table.data.length : table.columns.length
    if (count === current) return true
    const removed = dimension === 'rows' ? table.data.slice(count) : table.data.map(row =>
      Object.fromEntries(table.columns.slice(count).map(column => [column.field, row[column.field]])))
    const containsContent = count < current && removed.some(row => Object.values(row).some(cell => cell && cell.type !== 'empty'))
    if (containsContent && !confirmed) { setPending({ dimension, count }); return false }
    const next = structuredClone(table)
    if (dimension === 'rows') {
      next.data = next.data.slice(0, count)
      next.rowsHeight = next.rowsHeight.slice(0, count)
      while (next.data.length < count) {
        next.data.push(Object.fromEntries(next.columns.map(column => [column.field, { type: 'empty', value: '' }])))
        next.rowsHeight.push(size.height)
      }
    } else {
      const removedFields = new Set(next.columns.slice(count).map(column => column.field))
      next.columns = next.columns.slice(0, count)
      next.data.forEach((row) => { for (const field of removedFields) delete row[field] })
      while (next.columns.length < count) {
        const field = `c_${crypto.randomUUID()}`
        next.columns.push({ field, title: '自定义', width: size.width })
        next.data.forEach((row) => { row[field] = { type: 'empty', value: '' } })
      }
    }
    submit(next)
    return true
  }
  const cancelShrink = () => {
    if (pending) setRevert({ dimension: pending.dimension, value: pending.dimension === 'rows' ? table.data.length : table.columns.length, token: Date.now() })
    setPending(undefined)
  }
  const openMaterial = (location: import('./types').CellLocation, kind: 'image' | 'video' | 'audio') => {
    if (!interactive || !view?.graph) return
    try {
      const edit = view.graph.edit(node.id)
      edit.recordActivity()
      setMaterial({ location, kind, table: structuredClone(table), edit, actor: view.getState().actorUserId })
      setMessage('')
    } catch (error) { setMessage(collaborationMessage(error)) }
  }
  const dragCell = (cell: import('./types').CellData, screenPosition: { x: number; y: number }) => {
    if (!interactive || !view?.graph || cell.type === 'empty' || !cell.value) return
    try {
      const edit = view.graph.edit(node.id)
      edit.recordActivity()
      const position = reactFlow.screenToFlowPosition(screenPosition)
      if (!edit.isCurrent()) throw new Error('画布或节点编辑权已变化，请重试')
      const content = cell.type === 'text' ? { type: 'text' as const, value: cell.value } : { type: 'media' as const, url: cell.value }
      void view.graph.apply({ type: 'create', nodeType: cell.type, position, content }, edit.version)
        .catch(error => setMessage(collaborationMessage(error)))
    } catch (error) { setMessage(collaborationMessage(error)) }
  }
  const compose = async () => {
    if (!editable || !safe || composing || !view?.editors || !canComposeStoryboardGrid(table)) return
    setComposing(true)
    setMessage('')
    let session: Awaited<ReturnType<NonNullable<CollaborationView['editors']>['storyboardExport']>> | undefined
    try {
      await view.graph?.flushParameters?.(node.id)
      const binding = getCanvasViewBinding()
      const current = binding?.store.getState().nodes.find(item => item.id === node.id)
      const currentTable = readStoryboardTable(current?.data.table ?? setting.defaultStoryboardTable)
      if (
        binding?.collaboration !== view ||
        !currentTable ||
        canonicalJson(JSON.parse(JSON.stringify(currentTable)) as JsonObject) !==
          canonicalJson(JSON.parse(JSON.stringify(table)) as JsonObject)
      )
        throw new Error('表格已变化，请重新合成宫格')
      session = await view.editors.storyboardExport(node.id)
      if (session.pending) setRecovery(session)
      session.recordActivity()
      const file = await composeStoryboardGridToFile(table)
      if (!session.isCurrent()) throw new Error('画布或节点编辑权已变化，请重新选择')
      await session.save(file)
      setRecovery(undefined)
      setMessage('宫格合成完成')
    } catch (error) {
      if (session?.pending) setRecovery(session)
      setMessage(collaborationMessage(error))
    } finally { setComposing(false) }
  }

  return <div className={`relative rounded-2xl ${interactive ? 'nodrag ring-2 ring-[#4155F0]' : ''}`}>
    {recovery && <LocalExportRecoveryNotice recovery={recovery} onClear={() => setRecovery(undefined)} />}
    <div onDoubleClick={(event) => { if (editable && safe) { event.stopPropagation(); setEditing(true) } }}>
      <StoryboardTable nodeId={node.id} table={table} editing={interactive} expanded={expanded} selectionMode={generateMode}
        selectedRowIndexes={rows}
        onToggleRow={row =>
          setRows(current =>
            current.includes(row) ? current.filter(value => value !== row) : [...current, row].sort((a, b) => a - b),
          )
        }
        onToggleAllRows={() => setRows(current => current.length === table.data.length ? [] : table.data.map((_, index) => index))}
        defaultCellWidth={size.width} defaultCellHeight={size.height}
        onChange={(next) => { if (interactive) submit(next) }} onCellSizeManualChange={(next) => { if (interactive) submit(next, 'custom') }}
        onOpenUploadFor={openMaterial} onDragCellOutToCanvas={dragCell} />
    </div>
    {!safe && <p role='alert' className='text-sm text-white/75'>此表格含有当前版本无法编辑的字段，请在基线画布修改</p>}
    {message && <p role='status' className='text-sm text-white/75'>{message}</p>}
    <NodeToolbar isVisible={!!node.selected && !heldByOther} position={Position.Top} align='center' offset={36}>
      <StoryboardNodeOperation
        collaborative
        showCompose={!!view?.editors}
        rowsCount={table.data.length}
        colsCount={table.columns.length}
        editing={interactive}
        expanded={expanded}
        aspectRatio={ratio}
        generateMode={generateMode} onEnterGenerateMode={view?.editors ? () => {
          if (!editable || !safe) return
          if (typeof batchParams.model !== 'string' || !batchParams.model) {
            const defaults = creareDefaultParamsV2(modelsMap, 'image', undefined, undefined, modelNodePermission)
            change({ storyboardParams: JSON.parse(JSON.stringify(defaults)) as JsonObject })
          }
          setRows([]); setGenerateMode(true)
        } : undefined}
        onCancelGenerateMode={() => { setGenerateMode(false); setRows([]) }}
        generateParamBar={<StoryboardGenerateParamBar params={batchParams} requireImageToImage={selectedRowsHaveImage(table, rows)}
          onChange={next => change({ storyboardParams: JSON.parse(JSON.stringify(next)) as JsonObject })} />}
        generateAction={
          view?.editors && <NativeToolRunControl
            disabled={
              !editable ||
                  view.getState().canExecute === false ||
                  !rows.length ||
          findSelectedRowsMissingText(table, rows).length > 0 || typeof batchParams.model !== 'string' || !batchParams.model}
            open={() => view.editors!.storyboard(node.id, { rows, params: JSON.parse(JSON.stringify(batchParams)) as JsonObject })} />}
        canCompose={canComposeStoryboardGrid(table)} composing={composing} tableOpsDisabled={!editable || !safe} countInputRevert={revert}
        onAspectRatioChange={(next) => {
          if (!editable || !safe) return
          if (next === 'custom') change({ aspectRatio: next })
          else submit(applyUniformCellSize(table, computeCellSizeFromAspectRatio(next)), next)
        }}
        onRowsCountChange={count => resize('rows', count)} onColsCountChange={count => resize('cols', count)}
        onToggleExpand={() => setExpanded(value => !value)} onExitEdit={() => setEditing(false)}
        onComposeGrid={() => {
          void compose()
        }}
        onDownloadExcel={() => {
          void exportTableToExcel(table).catch(error => setMessage(collaborationMessage(error)))
        }}
        onCopy={() => {}}
        onDelete={() => {}}
      />
    </NodeToolbar>
    {!!node.selected && !generateMode && view && <NodeToolbar isVisible position={Position.Bottom} align='center'>
      <CollaborativeStoryboardPrompt node={node} editable={editable && safe} change={change} view={view} />
    </NodeToolbar>}
    <Dialog open={!!pending} onOpenChange={(open) => { if (!open) cancelShrink() }}>
      <DialogContent className='max-w-[420px]'>
        <DialogTitle>是否仍要继续缩小表格？</DialogTitle>
        <p>表格缩小范围内存在已编辑内容，确认修改后该部分内容将被删除</p>
        <div className='flex justify-end gap-2'>
          <button type='button' onClick={cancelShrink}>取消</button>
          <button type='button' disabled={!editable} onClick={() => { if (pending) resize(pending.dimension, pending.count, true); setPending(undefined) }}>确定</button>
        </div>
      </DialogContent>
    </Dialog>
    {material && view && <StoryboardMaterialDialog
      view={view}
      nodeId={node.id}
      selection={material}
      close={() => setMaterial(undefined)}
    />}
  </div>
}
