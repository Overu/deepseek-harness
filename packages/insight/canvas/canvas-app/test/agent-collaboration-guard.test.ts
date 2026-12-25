// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ collaborative: true }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (selector: (state: { readOnly: boolean }) => boolean) => selector({ readOnly: true }) }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => fixture.collaborative ? { collaboration: {
  getState: () => ({ occupancy: new Map() }), subscribe: () => () => {},
} } : undefined }))
vi.mock('../src/collaboration/CollaborationPresence', () => ({ NodeOccupancy: () => null }))
vi.mock('../src/collaboration/AdvancedToolNode', () => ({ AdvancedToolNode: ({ type }: { type: string }) => createElement('div', { 'data-safe-tool': type }) }))
import withReadOnlyNodeGuard from '../legacy/src/components/canvasFlow/components/nodeControl/withReadOnlyNodeGuard'

it('routes tool nodes through their shared editors and passes selection to native group titles', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const Component = ({ selected }: { id: string; type: string; selected: boolean }) => createElement('div', { 'data-selected': selected })
  const Guarded = withReadOnlyNodeGuard(Component)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    for (const type of ['group', 'text', 'image', 'video', 'audio']) {
      await act(async () => root.render(createElement(Guarded, { id: 'n', type, selected: true })))
      expect(host.querySelector('[data-selected]')?.getAttribute('data-selected'), type).toBe('true')
    }
    for (const type of ['videoEditorTool', 'directorDeskTool', 'poseTool']) {
      await act(async () => root.render(createElement(Guarded, { id: 'n', type, selected: true })))
      expect(host.querySelector('[data-safe-tool]')?.getAttribute('data-safe-tool')).toBe(type)
      expect(host.querySelector('[data-selected]')).toBeNull()
      expect(host.querySelector('[data-readonly-node-guard]')).toBeNull()
    }
    fixture.collaborative = false
    await act(async () => root.render(createElement(Guarded, { id: 'n', type: 'group', selected: true })))
    expect(host.querySelector('[data-selected]')?.getAttribute('data-selected')).toBe('true')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    fixture.collaborative = true
    vi.unstubAllGlobals()
  }
})
