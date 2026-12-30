import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from 'react'
import { applyEdgeChanges, applyNodeChanges, NodeResizer, type Connection, type Edge, type EdgeChange, type Node, type NodeChange } from '@xyflow/react'
import { toast } from 'sonner'
import type { CollaborationView } from '../../../../src/collaboration/view'
import { collaborationMessage } from '../../../../src/collaboration/error-message'
import { getCanvasViewBinding } from '../../../../src/canvas-service-binding'
import toolUtil from './utils/toolUtil'

type Gesture = ReturnType<NonNullable<CollaborationView['graph']>['begin']>
type Geometry = { x: number; y: number; width: number; height: number }
type Active = { gesture: Gesture; ids: string[]; ready: boolean; positions: Map<string, { x: number; y: number }>; finished: boolean }
type ResizeContext = { activeId?: string; begin(id: string): void; finish(id: string, size: Geometry): void }

/** Moving a selected parent already moves its children in React Flow. */
function selectedRoots(moving: Node[], nodes: Node[]): Node[] {
  const selected = new Set(moving.map(node => node.id))
  const byId = new Map(nodes.map(node => [node.id, node]))
  return moving.filter((node) => {
    let parent = node.parentId
    const visited = new Set<string>()
    while (parent && !visited.has(parent)) {
      if (selected.has(parent)) return false
      visited.add(parent)
      parent = byId.get(parent)?.parentId
    }
    return true
  })
}
const Resize = createContext<ResizeContext | null>(null)
const subscribeEmpty = () => () => {}
const noEdit = () => false

/** Attach the existing React Flow resizer without enabling legacy node mutations. */
export function withCollaborationResize<P extends { id: string; selected?: boolean; data?: Record<string, unknown> }>(
  Component: ComponentType<P>,
  media = false,
): ComponentType<P> {
  return function CollaborationResizableNode(props: P) {
    const resize = useContext(Resize)
    const view = getCanvasViewBinding()?.collaboration
    const canEdit = useSyncExternalStore(view?.subscribe ?? subscribeEmpty, () => !!view?.graph && view.getState().canEdit, noEdit)
    const heldByOther = useSyncExternalStore(view?.subscribe ?? subscribeEmpty, () => {
      const occupant = view?.getState().occupancy.get(props.id)
      return !!occupant && !occupant.owned
    }, noEdit)
    const meta = props.data?.dimensionMeta
    const pending = !!meta && typeof meta === 'object' && 'status' in meta && meta.status === 'pending'
    const minWidth = media && props.data?.value ? toolUtil.minWidth : toolUtil.defaultWidth
    const minHeight = media ? toolUtil.minHeight : toolUtil.defaultHeight
    return <>
      <Component {...props} />
      {resize && <NodeResizer
        nodeId={props.id}
        minWidth={minWidth}
        minHeight={minHeight}
        keepAspectRatio={media}
        isVisible={!!props.selected && !pending && !heldByOther && (canEdit || resize.activeId === props.id)}
        onResizeStart={() => resize.begin(props.id)} onResizeEnd={(_, size) => resize.finish(props.id, size)} />}
    </>
  }
}

/** Keep unconfirmed geometry in this view while the resident service owns the graph. */
export function useCollaborationGraph(
  view: CollaborationView | undefined,
  nodes: Node[],
  edges: Edge[],
  setNodes: (nodes: Node[]) => void,
  onSelectionCleared?: (id: null) => void,
) {
  const [geometry, setGeometry] = useState<Map<string, Partial<Node>>>(() => new Map())
  const [measurements, setMeasurements] = useState<Map<string, Partial<Node>>>(() => new Map())
  const [edgeSelection, setEdgeSelection] = useState<Map<string, boolean>>(() => new Map())
  const [resizeId, setResizeId] = useState<string>()
  const [gestureActive, setGestureActive] = useState(false)
  const [gesturePending, setGesturePending] = useState(false)
  const connected = useSyncExternalStore(view?.subscribe ?? subscribeEmpty, () => !!view?.getState().connected && view.getState().status === 'ready', noEdit)
  const canInteract = useSyncExternalStore(view?.subscribe ?? subscribeEmpty, () => !!view?.graph && view.getState().canEdit, noEdit)
  const active = useRef<Active | null>(null)
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes

  const clear = useCallback((current: Active) => {
    if (active.current !== current) return
    active.current = null
    setGestureActive(false)
    setGesturePending(false)
    setGeometry(new Map())
    setResizeId(undefined)
  }, [])
  const cancel = useCallback(() => {
    const current = active.current
    if (!current) return
    if (!current.finished) current.gesture.cancel()
    clear(current)
  }, [clear])
  useEffect(() => cancel, [cancel, view])
  // Starting an editor upgrades its subscription and briefly disconnects before granting the lease.
  useEffect(() => { if (!connected && active.current?.ready && !active.current.finished) cancel() }, [cancel, connected])
  useEffect(() => {
    const onBlur = () => { if (!active.current?.finished) cancel() }
    window.addEventListener('blur', onBlur)
    window.addEventListener('pointercancel', onBlur)
    return () => { window.removeEventListener('blur', onBlur); window.removeEventListener('pointercancel', onBlur) }
  }, [cancel])

  const begin = useCallback((ids: string[]) => {
    if (active.current?.finished) return
    if (
      active.current &&
        !active.current.finished &&
        ids.length === active.current.ids.length &&
        ids.every(id => active.current?.ids.includes(id))
    )
      return
    cancel()
    if (!view?.graph || !ids.length) return
    try {
      const current: Active = { gesture: view.graph.begin(ids), ids, ready: false, positions: new Map(), finished: false }
      active.current = current
      setGestureActive(true)
      setGesturePending(true)
      void current.gesture.ready.then(() => {
        if (active.current !== current || current.finished) return
        current.ready = true
        setGeometry(new Map([...current.positions].map(([id, position]) => [id, { position }])))
      }).catch((error) => {
        if (active.current !== current || current.finished) return
        clear(current)
        toast.error(collaborationMessage(error))
      })
    } catch (error) { toast.error(collaborationMessage(error)) }
  }, [cancel, clear, view])

  const finish = useCallback((action: Parameters<Gesture['finish']>[0]) => {
    const current = active.current
    if (!current || current.finished) return
    current.finished = true
    setGestureActive(false)
    void current.gesture.finish(action).catch(error => toast.error(collaborationMessage(error))).finally(() => clear(current))
  }, [clear])

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const selection = changes.filter(change => change.type === 'select')
    if (selection.length) {
      nodesRef.current = applyNodeChanges(selection, nodesRef.current)
      setNodes(nodesRef.current)
      // Escape clears React Flow selection without firing onPaneClick.
      if (view && !nodesRef.current.some(node => node.selected)) onSelectionCleared?.(null)
    }
    const dimensions = changes.filter(change => change.type === 'dimensions')
    if (dimensions.length && !active.current) {
      setMeasurements((previous) => {
        const source = nodesRef.current.map(node => ({ ...node, ...previous.get(node.id) }))
        const updated = applyNodeChanges(dimensions, source)
        const next = new Map(previous)
        for (const node of updated) if (dimensions.some(change => change.id === node.id)) next.set(node.id, { measured: node.measured })
        return next
      })
    }
    const current = active.current
    if (!current || current.finished) return
    const relevant = changes.filter(change => 'id' in change && current.ids.includes(change.id) && (change.type === 'position' || change.type === 'dimensions'))
    for (const change of relevant) if (change.type === 'position' && change.position) current.positions.set(change.id, change.position)
    if (!current.ready || !relevant.length) return
    setGeometry((previous) => {
      const source = nodesRef.current.map(node => ({ ...node, ...previous.get(node.id) }))
      const updated = applyNodeChanges(relevant, source)
      return new Map(
        updated
          .filter(node => current.ids.includes(node.id))
          .map(node => [
            node.id,
            { position: node.position, width: node.width, height: node.height, measured: node.measured },
          ]),
      )
    })
  }, [setNodes, view, onSelectionCleared])

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const selection = changes.filter(change => change.type === 'select')
    if (!selection.length) return
    setEdgeSelection((previous) => {
      const updated = applyEdgeChanges(selection, edges.map(edge => ({ ...edge, selected: previous.get(edge.id) ?? edge.selected })))
      return new Map(updated.map(edge => [edge.id, !!edge.selected]))
    })
  }, [edges])
  const onConnect = useCallback((connection: Connection) => {
    if (!view?.graph || !connection.source || !connection.target) return
    void view.graph.apply({ type: 'connect', ...connection }).catch(error => toast.error(collaborationMessage(error)))
  }, [view])
  const startDrag = useCallback(
    (_event: unknown, node: Node, moving: Node[]) =>
      begin(selectedRoots(moving.length ? moving : [node], nodesRef.current).map(item => item.id)),
    [begin],
  )
  const stopDrag = useCallback((_event: unknown, node: Node, moving: Node[]) => {
    const current = active.current
    if (!current) return
    const positions = (moving.length ? moving : [node]).filter(item => current.ids.includes(item.id)).map((item) => {
      const position = current.positions.get(item.id) ?? item.position
      return { id: item.id, ...position }
    })
    finish({ type: 'move', positions })
  }, [finish])
  const startSelectionDrag = useCallback(
    (_event: unknown, moving: Node[]) => begin(selectedRoots(moving, nodesRef.current).map(node => node.id)),
    [begin],
  )
  const stopSelectionDrag = useCallback(
    (event: unknown, moving: Node[]) => {
      if (moving.length) stopDrag(event, moving[0], moving)
    },
    [stopDrag],
  )
  const resize = { activeId: resizeId, begin: (id: string) => { if (active.current?.finished) return; begin([id]); if (active.current) setResizeId(id) }, finish: (id: string, size: Geometry) => finish({ type: 'resize', id, ...size }) }
  const displayedNodes = useMemo(() => nodes.map((node) => {
    const measured = measurements.get(node.id)
    const preview = geometry.get(node.id)
    return measured || preview ? { ...node, ...measured, ...preview } : node
  }), [nodes, measurements, geometry])
  const displayedEdges = useMemo(() => edges.map((edge) => {
    const selected = edgeSelection.get(edge.id)
    return selected === undefined || selected === edge.selected ? edge : { ...edge, selected }
  }), [edges, edgeSelection])
  return {
    nodes: displayedNodes,
    edges: displayedEdges,
    onNodesChange,
    onEdgesChange,
    onConnect,
    startDrag,
    stopDrag,
    startSelectionDrag,
    stopSelectionDrag,
    resize,
    canInteract,
    gestureActive,
    gesturePending,
  }
}

export const CollaborationResizeContext = Resize
