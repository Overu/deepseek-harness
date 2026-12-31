// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  binding: undefined as undefined | { collaboration: { getState(): object; subscribe(listener: () => void): () => void } },
  node: { id: 'n', type: 'image', data: { value: 'https://example.test/image.png' } } as { id: string; type: string; data: { value: string; type?: string }; editable?: boolean; deletable?: boolean },
  download: vi.fn(),
}))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => fixture.binding }))
vi.mock('@/utils', () => ({ downloadFile: fixture.download }))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (select: (state: object) => unknown) => select({ nodes: [fixture.node], edges: [], toolNodePermission: null }) }))
vi.mock('../src/collaboration/LibraryPicker', () => ({ CollaborationLibraryPicker: ({ label, allowLocal, children }: { label: string; allowLocal: boolean; children: ReactNode }) => createElement('button', { 'aria-label': label, 'data-local': allowLocal }, children) }))
vi.mock('../legacy/src/components/canvasFlow/components/nodeControl/NodeOperationTools', () => ({ default: () => createElement('button', null, '更多工具') }))
vi.mock('../legacy/src/components/canvasFlow/components/CanvasAssetPreview', () => ({ default: () => null }))
vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipProvider: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: () => null,
}))
import NodeOperation from '../legacy/src/components/canvasFlow/components/nodeControl/NodeOperation'

it('keeps the baseline actions and disables collaborative writes until this node has an editable lock', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let state = { selectedId: 'n', locked: false, canEdit: false }
  const listeners = new Set<() => void>()
  const update = (next: typeof state) => { state = next; listeners.forEach(listener => listener()) }
  fixture.binding = {
    collaboration: {
      getState: () => state,
      subscribe: (listener) => {
        listeners.add(listener); return () => listeners.delete(listener)
      } } }
  const copy = vi.fn(); const remove = vi.fn()
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  const render = (props: Record<string, unknown> = {}) => root.render(createElement(NodeOperation, {
    type: 'image', nodeId: 'n', url: fixture.node.data.value, contentType: 'upload', onCopy: copy, onDelete: remove, ...props,
  }))
  try {
    await act(async () => render())
    const button = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
    expect(button('复制')?.disabled).toBe(true)
    expect(button('删除')?.disabled).toBe(true)
    expect(button('预览')?.disabled).toBe(false)
    expect(button('上传')?.dataset.local).toBe('true')
    expect(container.textContent).not.toContain('画布操作')
    expect(container.querySelector('[inert]')).not.toBeNull()
    await act(async () => update({ selectedId: 'n', locked: true, canEdit: true }))
    expect(button('复制')?.disabled).toBe(false)
    expect(button('删除')?.disabled).toBe(false)
    expect(container.querySelector('[inert]')).toBeNull()
    await act(async () => button('复制')!.click())
    expect(copy).toHaveBeenCalledOnce()
    await act(async () => update({ selectedId: 'other', locked: true, canEdit: true }))
    expect(button('删除')?.disabled).toBe(true)
    fixture.node.deletable = false
    await act(async () => render())
    expect(button('复制')).toBeNull()
    expect(button('删除')).toBeNull()
    fixture.node.deletable = undefined
    fixture.node.editable = false
    await act(async () => render())
    expect(button('上传')).toBeNull()
    fixture.node.editable = undefined
    await act(async () => render({ status: 'running' }))
    expect(button('删除')).toBeNull()
    expect(button('上传')).toBeNull()
    await act(async () => render({ showTools: false, downloadFileInfo: { url: 'https://example.test/layers.psd', filename: 'layers.psd' } }))
    expect(container.textContent).not.toContain('更多工具')
    await act(async () => button('下载')!.click())
    expect(fixture.download).toHaveBeenCalledWith('https://example.test/layers.psd', 'layers.psd')
  } finally {
    await act(async () => root.unmount()); container.remove(); fixture.binding = undefined; vi.unstubAllGlobals()
    fixture.node.editable = undefined; fixture.node.deletable = undefined
  }
})
