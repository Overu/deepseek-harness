// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { Node } from '@xyflow/react'
import { useCollaborationGraph } from '../legacy/src/components/canvasFlow/useCollaborationGraph'
import { unavailablePeople } from '../src/collaboration/people'
import type { CollaborationView, CollaborationViewState } from '../src/collaboration/view'

describe('collaboration graph projection', () => {
  it('keeps drag coordinates outside the shared store until the lease is ready and the command finishes', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const state: CollaborationViewState = { status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
      people: unavailablePeople(),
      occupancy: new Map(),
      canEdit: true,
      canDraft: false,
      hasDraft: false,
      conflict: false,
      saving: false,
      locked: false,
    }
    let acquire!: () => void
    const ready = new Promise<void>((resolve) => { acquire = resolve })
    let commit!: () => void
    const result = new Promise<string[]>((resolve) => { commit = () => resolve(['n']) })
    const finish = vi.fn(() => result)
    const cancel = vi.fn()
    const view: CollaborationView = { getState: () => state, subscribe: () => () => {}, graph: { edit: vi.fn(), version: () => '1', begin: vi.fn(() => ({ ready, finish, cancel })), apply: vi.fn() },
      select: vi.fn(), change: vi.fn(), save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn() }
    const original: Node[] = [{ id: 'n', type: 'text', position: { x: 0, y: 0 }, data: {} }]
    const setNodes = vi.fn()
    let surface!: ReturnType<typeof useCollaborationGraph>
    function Test() { surface = useCollaborationGraph(view, original, [], setNodes); return null }
    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      await act(async () => root.render(createElement(Test)))
      await act(async () => surface.startDrag(null, original[0], [original[0]]))
      expect(surface.gesturePending).toBe(true)
      await act(async () => surface.onNodesChange([{ id: 'n', type: 'position', position: { x: 9, y: 13 }, dragging: true }]))
      expect(surface.nodes[0].position).toEqual({ x: 0, y: 0 })
      expect(setNodes).not.toHaveBeenCalled()
      await act(async () => acquire())
      expect(surface.nodes[0].position).toEqual({ x: 9, y: 13 })
      expect(original[0].position).toEqual({ x: 0, y: 0 })
      await act(async () => surface.stopDrag(null, original[0], [original[0]]))
      expect(finish).toHaveBeenCalledWith({ type: 'move', positions: [{ id: 'n', x: 9, y: 13 }] })
      expect(surface.gesturePending).toBe(true)
      await act(async () => window.dispatchEvent(new Event('blur')))
      expect(cancel).not.toHaveBeenCalled()
      await act(async () => commit())
      expect(surface.gesturePending).toBe(false)
      expect(surface.nodes[0].position).toEqual({ x: 0, y: 0 })
      expect(setNodes).not.toHaveBeenCalled()
    } finally {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
    }
  })

  it('keeps selection in the shared store and cancels a gesture after disconnect', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    let state: CollaborationViewState = { status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
      people: unavailablePeople(),
      occupancy: new Map(),
      canEdit: true,
      canDraft: false,
      hasDraft: false,
      conflict: false,
      saving: false,
      locked: false,
    }
    const listeners = new Set<() => void>()
    const cancel = vi.fn()
    const finish = vi.fn()
    const view: CollaborationView = {
      getState: () => state,
      subscribe: (listener) => {
        listeners.add(listener); return () => listeners.delete(listener)
      },
      graph: { edit: vi.fn(), version: () => '1', begin: vi.fn(() => ({ ready: Promise.resolve(), finish, cancel })), apply: vi.fn() },
      select: vi.fn(), change: vi.fn(), save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn() }
    const original: Node[] = [{ id: 'n', type: 'text', position: { x: 0, y: 0 }, data: {} }]
    const setNodes = vi.fn()
    let surface!: ReturnType<typeof useCollaborationGraph>
    function Test() { surface = useCollaborationGraph(view, original, [], setNodes); return null }
    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      await act(async () => root.render(createElement(Test)))
      await act(async () => surface.onNodesChange([{ id: 'n', type: 'select', selected: true }]))
      expect(setNodes).toHaveBeenLastCalledWith([{ ...original[0], selected: true }])
      await act(async () => surface.startDrag(null, original[0], [original[0]]))
      await act(async () => surface.onNodesChange([{ id: 'n', type: 'position', position: { x: 9, y: 13 }, dragging: true }]))
      expect(surface.nodes[0].position).toEqual({ x: 9, y: 13 })
      await act(async () => { state = { ...state, connected: false, status: 'offline' }; listeners.forEach(listener => listener()) })
      expect(cancel).toHaveBeenCalledOnce()
      expect(surface.nodes[0].position).toEqual({ x: 0, y: 0 })
      await act(async () => surface.stopDrag(null, original[0], [original[0]]))
      expect(finish).not.toHaveBeenCalled()
    } finally {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
    }
  })

  it('submits a multi-selection drag with all final coordinates', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const state: CollaborationViewState = { status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
      people: unavailablePeople(),
      occupancy: new Map(),
      canEdit: true,
      canDraft: false,
      hasDraft: false,
      conflict: false,
      saving: false,
      locked: false,
    }
    const finish = vi.fn(async () => [])
    const view: CollaborationView = { getState: () => state, subscribe: () => () => {},
      graph: { edit: vi.fn(), version: () => '1', begin: vi.fn(() => ({ ready: Promise.resolve(), finish, cancel: vi.fn() })), apply: vi.fn() },
      select: vi.fn(), change: vi.fn(), save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn() }
    const original: Node[] = [{ id: 'a', position: { x: 0, y: 1 }, data: {} }, { id: 'b', position: { x: 2, y: 3 }, data: {} }]
    let surface!: ReturnType<typeof useCollaborationGraph>
    function Test() { surface = useCollaborationGraph(view, original, [], vi.fn()); return null }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Test)))
      await act(async () => surface.startSelectionDrag(null, original))
      await act(async () => surface.onNodesChange([{ id: 'a', type: 'position', position: { x: 10, y: 11 } }, { id: 'b', type: 'position', position: { x: 12, y: 13 } }]))
      await act(async () => surface.stopSelectionDrag(null, original))
      expect(finish).toHaveBeenCalledWith({ type: 'move', positions: [{ id: 'a', x: 10, y: 11 }, { id: 'b', x: 12, y: 13 }] })
    } finally {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
    }
  })

  it('retains a pending gesture while the editor session upgrades its connection', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    let state: CollaborationViewState = { status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
      people: unavailablePeople(),
      occupancy: new Map(),
      canEdit: true,
      canDraft: false,
      hasDraft: false,
      conflict: false,
      saving: false,
      locked: false,
    }
    const listeners = new Set<() => void>()
    let grant!: () => void
    const ready = new Promise<void>((resolve) => { grant = resolve })
    const cancel = vi.fn()
    const finish = vi.fn(async () => [])
    const view: CollaborationView = {
      getState: () => state,
      subscribe: (listener) => {
        listeners.add(listener); return () => listeners.delete(listener)
      },
      graph: { edit: vi.fn(), version: () => '1', begin: vi.fn(() => ({ ready, finish, cancel })), apply: vi.fn() },
      select: vi.fn(), change: vi.fn(), save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn() }
    const nodes: Node[] = [{ id: 'n', position: { x: 0, y: 0 }, data: {} }]
    let surface!: ReturnType<typeof useCollaborationGraph>
    function Test() { surface = useCollaborationGraph(view, nodes, [], vi.fn()); return null }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Test)))
      await act(async () => surface.startDrag(null, nodes[0], nodes))
      await act(async () => { state = { ...state, connected: false, status: 'connecting', canEdit: false }; listeners.forEach(listener => listener()) })
      expect(cancel).not.toHaveBeenCalled()
      await act(async () => { state = { ...state, connected: true, status: 'ready' }; listeners.forEach(listener => listener()); grant() })
      await act(async () => surface.onNodesChange([{ type: 'position', id: 'n', position: { x: 4, y: 7 } }]))
      await act(async () => surface.stopDrag(null, nodes[0], nodes))
      expect(finish).toHaveBeenCalledWith({ type: 'move', positions: [{ id: 'n', x: 4, y: 7 }] })
    } finally {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
    }
  })
})

it('moves only a selected ancestor when its child is also selected', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const state: CollaborationViewState = { status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
    people: unavailablePeople(),
    occupancy: new Map(),
    canEdit: true,
    canDraft: false,
    hasDraft: false,
    conflict: false,
    saving: false,
    locked: false,
  }
  const finish = vi.fn(async () => [])
  const begin = vi.fn(() => ({ ready: Promise.resolve(), finish, cancel: vi.fn() }))
  const view: CollaborationView = { getState: () => state, subscribe: () => () => {}, graph: { edit: vi.fn(), version: () => '1', begin, apply: vi.fn() },
    select: vi.fn(), change: vi.fn(), save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn() }
  const nodes: Node[] = [{ id: 'g', type: 'group', position: { x: 20, y: 20 }, data: {} },
    { id: 'c', parentId: 'g', position: { x: 10, y: 10 }, data: {} }]
  let surface!: ReturnType<typeof useCollaborationGraph>
  function Test() { surface = useCollaborationGraph(view, nodes, [], vi.fn()); return null }
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(createElement(Test)))
    await act(async () => surface.startSelectionDrag(null, nodes))
    expect(begin).toHaveBeenCalledWith(['g'])
    await act(async () => surface.onNodesChange([{ type: 'position', id: 'g', position: { x: 40, y: 45 } }, { type: 'position', id: 'c', position: { x: 30, y: 35 } }]))
    await act(async () => surface.stopSelectionDrag(null, nodes))
    expect(finish).toHaveBeenCalledWith({ type: 'move', positions: [{ id: 'g', x: 40, y: 45 }] })
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals() }
})

it('preserves consecutive selection changes before a React rerender', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const state: CollaborationViewState = { status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
    people: unavailablePeople(),
    occupancy: new Map(),
    canEdit: true,
    canDraft: false,
    hasDraft: false,
    conflict: false,
    saving: false,
    locked: false,
  }
  const view: CollaborationView = { getState: () => state, subscribe: () => () => {}, graph: { edit: vi.fn(), version: () => '1', begin: vi.fn(), apply: vi.fn() },
    select: vi.fn(), change: vi.fn(), save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn() }
  const nodes: Node[] = [{ id: 'a', position: { x: 0, y: 0 }, data: {} }, { id: 'b', position: { x: 0, y: 0 }, data: {} }]
  const setNodes = vi.fn()
  const clearSelection = vi.fn()
  let surface!: ReturnType<typeof useCollaborationGraph>
  function Test() { surface = useCollaborationGraph(view, nodes, [], setNodes, clearSelection); return null }
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(createElement(Test)))
    await act(async () => {
      surface.onNodesChange([{ type: 'select', id: 'a', selected: true }])
      surface.onNodesChange([{ type: 'select', id: 'b', selected: true }])
    })
    expect(setNodes).toHaveBeenLastCalledWith(nodes.map(node => ({ ...node, selected: true })))
    await act(async () => {
      surface.onNodesChange([{ type: 'select', id: 'a', selected: false }])
      surface.onNodesChange([{ type: 'select', id: 'b', selected: false }, { type: 'select', id: 'a', selected: true }])
    })
    expect(clearSelection).not.toHaveBeenCalled()
    await act(async () => surface.onNodesChange([{ type: 'select', id: 'a', selected: false }]))
    expect(clearSelection).toHaveBeenCalledExactlyOnceWith(null)
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals() }
})
