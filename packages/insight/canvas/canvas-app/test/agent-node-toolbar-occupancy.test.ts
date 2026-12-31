// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useNodeHeldByOther } from '../src/collaboration/nodeToolbar'
import type { CollaborationView } from '../src/collaboration/view'

it('hides editing controls while another collaborator holds the selected node', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const listeners = new Set<() => void>()
  let occupancy = new Map<string, { userId: string; owned: boolean }>()
  const view = { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    getState: () => ({ occupancy }) } as CollaborationView
  function Test() { return useNodeHeldByOther(view, 'n') ? null : createElement('button', null, '编辑') }
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(createElement(Test)))
    expect(host.querySelector('button')).not.toBeNull()
    occupancy = new Map([['n', { userId: '2', owned: false }]])
    await act(async () => { for (const listener of listeners) listener() })
    expect(host.querySelector('button')).toBeNull()
    occupancy = new Map([['n', { userId: '1', owned: true }]])
    await act(async () => { for (const listener of listeners) listener() })
    expect(host.querySelector('button')).not.toBeNull()
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals() }
})
