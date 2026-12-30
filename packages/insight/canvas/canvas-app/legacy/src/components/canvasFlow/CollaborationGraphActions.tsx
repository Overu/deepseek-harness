import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { NodeToolbar, Position, useEdges, useNodes } from '@xyflow/react'
import { toast } from 'sonner'
import { nodeOperationsFor } from '@/store/nodeOperations'
import { useFlowStore } from '@/store/flowStore'
import { deferCanvasInput, runHistory, nodeClipboardMarker } from '../../../../src/collaboration/historyControls'
import { getCanvasViewBinding } from '../../../../src/canvas-service-binding'
import { CollaborationWorkflowRunControls } from '../../../../src/collaboration/RunControls'
import { GroupRunControls } from '../../../../src/collaboration/GroupRunControls'
import { collaborationMessage } from '../../../../src/collaboration/error-message'
import { validateNativeResize, type GraphAction } from '../../../../src/collaboration/graphActions'
import { graphCopy as copy } from './collaborationGraphCopy'
import { SelectionActions, selectionToolbarClass } from './components/canvasControl/SelectionActions'
import { getNonDeletableNodeIds } from '../../../../src/canvas-node-protection'
import type { LayoutMode } from './utils/autoLayout'
import { isCanvasToolType } from '../../../../src/collaboration/nativeMedia'

function nativeNode(type?: string) {
  return isCanvasToolType(type) || (!!type && ['text', 'image', 'video', 'audio'].includes(type))
}

interface CopySelection { ids: string[]; version: string; copies?: number }
/** Controls edit only the selected graph entities through the resident collaboration service. */
export function CollaborationGraphActions({ onReferenceSelection, onGraphSelection }: {
  onReferenceSelection?: () => void
  onGraphSelection?: (id: string | null) => void
}) {
  const binding = getCanvasViewBinding()
  const view = binding?.collaboration
  const graph = view?.graph
  const nodes = useNodes()
  const edges = useEdges()
  const selected = useMemo(() => nodes.filter(node => node.selected), [nodes])
  const roots = useMemo(() => {
    const ids = new Set(selected.map(node => node.id))
    const byId = new Map(nodes.map(node => [node.id, node]))
    return selected.filter((node) => {
      let parent = node.parentId
      const visited = new Set<string>()
      while (parent && !visited.has(parent)) {
        if (ids.has(parent)) return false
        visited.add(parent)
        parent = byId.get(parent)?.parentId
      }
      return true
    })
  }, [nodes, selected])
  const selectedEdges = useMemo(() => edges.filter(edge => edge.selected), [edges])
  const [busy, setBusy] = useState(false)
  const clipboard = useRef<CopySelection | undefined>(undefined)
  const busyRef = useRef(false)
  const mounted = useRef(true)
  const inactive = useMemo(() => ({ canEdit: false }), [])
  const state = useSyncExternalStore(
    view?.subscribe ?? (() => () => {}),
    view?.getState ?? (() => inactive),
    view?.getState ?? (() => inactive),
  )
  const enabled = !!graph && state.canEdit && !busy

  const apply = useCallback(async (action: GraphAction, expectedVersion: string) => {
    if (!graph || !view?.getState().canEdit || busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    try {
      const created = await nodeOperationsFor(view).apply(action, expectedVersion)
      if (mounted.current && (action.type === 'duplicate' || action.type === 'group') && created.length) {
        const selectedIds = new Set(created)
        const current = useFlowStore.getState()
        current.actions.setNodes(current.nodes.map(node => ({ ...node, selected: selectedIds.has(node.id) })))
        onReferenceSelection?.()
        const copied = current.nodes.filter(node => selectedIds.has(node.id))
        onGraphSelection?.(copied.length === 1 && nativeNode(copied[0].type) ? copied[0].id : null)
      } else if (mounted.current && (action.type === 'delete' || action.type === 'ungroup')) {
        onReferenceSelection?.()
        if (action.type === 'ungroup' || action.ids.length) onGraphSelection?.(null)
      }
      return true
    }
    catch (error) { toast.error(collaborationMessage(error)); return false }
    finally { busyRef.current = false; setBusy(false) }
  }, [graph, onGraphSelection, onReferenceSelection, view])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const duplicate = useCallback((selection: CopySelection) => {
    if (!graph || graph.version() !== selection.version) { toast.error(copy.stale); return }
    const copies = (selection.copies ?? 0) + 1
    const offset = { x: copies * 40, y: copies * 40 }
    void apply({ type: 'duplicate', ids: selection.ids, offset }, selection.version).then((confirmed) => {
      if (!confirmed || !mounted.current || clipboard.current !== selection) return
      // Advance only over this paste, never over a concurrent edit.
      clipboard.current = { ...selection, copies, version: String(BigInt(selection.version) + 1n) }
    })
  }, [apply, graph])

  const remove = useCallback(() => {
    if (!graph || (!selected.length && !selectedEdges.length)) return
    if (selected.some((node) => {
      const task = node.data.taskInfo
      return !!task && typeof task === 'object' && 'status' in task && task.status === 'running'
    })) { toast.error(copy.running); return }
    void apply({ type: 'delete', ids: selected.map(node => node.id), edgeIds: selectedEdges.map(edge => edge.id) }, graph.version())
  }, [apply, graph, selected, selectedEdges])

  const group = useCallback(() => {
    if (!graph || roots.length < 2) return
    void apply({ type: 'group', ids: roots.map(node => node.id) }, graph.version())
  }, [apply, graph, roots])

  const layout = useCallback((mode: LayoutMode) => {
    if (!graph || !selected.length) return
    const group = selected.length === 1 && selected[0].type === 'group' ? selected[0] : undefined
    const targets = group ? nodes.filter(node => node.parentId === group.id) : selected
    if (targets.length < 2) return
    void apply({ type: 'layout', ids: targets.map(node => node.id), mode }, graph.version())
  }, [apply, graph, nodes, selected])

  useEffect(() => {
    if (!graph || !view) return
    const onCopy = (event: ClipboardEvent) => {
      if (
        !selected.length ||
        !event.clipboardData ||
        event.defaultPrevented ||
        deferCanvasInput(event.target) ||
        !view.getState().canEdit
      )
        return
      event.clipboardData.setData('text/plain', nodeClipboardMarker)
      event.preventDefault()
      clipboard.current = { ids: selected.map(node => node.id), version: graph.version() }
      toast.success(copy.copied)
    }
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || deferCanvasInput(event.target) || !view.getState().canEdit || busyRef.current) return
      if (event.clipboardData?.files.length || event.clipboardData?.getData('text/plain') !== nodeClipboardMarker) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (clipboard.current) duplicate(clipboard.current)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || deferCanvasInput(event.target) || !view.getState().canEdit || busyRef.current) return
      const key = event.key.toLowerCase()
      const command = event.metaKey || event.ctrlKey
      let run: (() => void) | undefined
      if (command && !event.altKey && (key === 'z' || key === 'y')) run = () =>
        runHistory(view, key === 'y' || event.shiftKey ? 'redo' : 'undo')
      else if (command && !event.altKey && key === 'd' && selected.length) run = () => duplicate({ ids: selected.map(node => node.id), version: graph.version() })
      else if (command && !event.altKey && !event.shiftKey && key === 'g' && roots.length > 1) run = group
      else if (!command && !event.altKey && (key === 'backspace' || key === 'delete') && (selected.length || selectedEdges.length)) run = remove
      else if (!command && event.altKey && selected.length === 1 && ['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) run = () => {
        const node = selected[0]
        const dx = key === 'arrowleft' ? -10 : key === 'arrowright' ? 10 : 0
        const dy = key === 'arrowup' ? -10 : key === 'arrowdown' ? 10 : 0
        if (event.shiftKey) {
          const width = node.width ?? node.measured?.width
          const height = node.height ?? node.measured?.height
          if (width === undefined || height === undefined) return
          try { validateNativeResize(node, width + dx, height + dy) }
          catch (error) { toast.error(collaborationMessage(error)); return }
          void apply({ type: 'resize', id: node.id, x: node.position.x, y: node.position.y, width: width + dx, height: height + dy }, graph.version())
        } else void apply({ type: 'move', positions: [{ id: node.id, x: node.position.x + dx, y: node.position.y + dy }] }, graph.version())
      }
      if (!run) return
      event.preventDefault()
      event.stopImmediatePropagation()
      run()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('copy', onCopy, true)
    document.addEventListener('paste', onPaste, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('copy', onCopy, true)
      document.removeEventListener('paste', onPaste, true)
    }
  }, [apply, duplicate, graph, group, remove, roots, selected, selectedEdges, view])

  const groupNode = selected.length === 1 && selected[0].type === 'group' ? selected[0] : undefined
  if (!graph || !view || (!groupNode && selected.length < 2)) return null
  const targets = groupNode ? nodes.filter(node => node.parentId === groupNode.id) : selected
  const protectedIds = getNonDeletableNodeIds(nodes, edges)
  const protectedSelection = selected.some(node => protectedIds.has(node.id))
  const locked = selected.some(node => view.getState().occupancy?.get(node.id)?.owned === false)
  const ids = selected.map(node => node.id)
  if (locked) return null
  return (
    <NodeToolbar nodeId={ids} isVisible position={Position.Top} align='center' offset={groupNode ? 36 : undefined}>
      <div className={selectionToolbarClass} onDoubleClick={event => event.stopPropagation()}>
        {groupNode && view.generation && <GroupRunControls key={groupNode.id} view={view} node={groupNode} />}
        {!groupNode && view.generation && <CollaborationWorkflowRunControls key={ids.join(',')} view={view} nodes={selected} />}
        <SelectionActions
          nodes={targets}
          disabled={!enabled || locked}
          onGroup={roots.length > 1 ? group : undefined}
          onUngroup={groupNode && groupNode.data.ungroupable !== false && !protectedSelection
            ? () => void apply({ type: 'ungroup', id: groupNode.id }, graph.version()) : undefined}
          onLayout={layout}
          onCopy={groupNode ? undefined : () => duplicate({ ids, version: graph.version() })}
          onDelete={protectedSelection ? undefined : remove}
        />
      </div>
    </NodeToolbar>
  )
}
