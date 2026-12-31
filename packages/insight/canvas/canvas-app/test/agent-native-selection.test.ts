// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useNativeTextSelection } from '../src/collaboration/nativeTextSelection'
import { CollaborationError } from '../src/collaboration/protocol'

const report = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: report } }))
import type { CollaborationView } from '../src/collaboration/view'

it('views a peer-occupied node without requesting its lock and releases the previous selection', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const select = vi.fn(async () => {})
  const release = vi.fn(async () => {})
  const view = { getState: () => ({ status: 'ready', canEdit: true, locked: true, selectedId: 'old',
    occupancy: new Map([['peer', { userId: '2', owned: false }]]) }), select, release } as CollaborationView
  let change!: (id: string | null) => void
  function Test() { change = useNativeTextSelection(view)!; return null }
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(createElement(Test)))
    await act(async () => change('peer'))
    expect(release).toHaveBeenCalledExactlyOnceWith('old')
    expect(select).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals() }
})

it('keeps the node viewable without a toast if another editor wins the lock race', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  report.mockClear()
  const select = vi.fn(async () => { throw new CollaborationError('NODE_LOCKED', '节点已被占用') })
  const view = { getState: () => ({ status: 'ready', canEdit: true, locked: false, occupancy: new Map() }), select } as CollaborationView
  let change!: (id: string | null) => void
  function Test() { change = useNativeTextSelection(view)!; return null }
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(createElement(Test)))
    await act(async () => change('peer'))
    expect(select).toHaveBeenCalledExactlyOnceWith('peer')
    expect(report).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals() }
})
