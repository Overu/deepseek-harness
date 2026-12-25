// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

const fixture = vi.hoisted(() => ({ onSet: vi.fn(), onParent: vi.fn() }))
vi.mock('../legacy/src/components/canvasFlow/hooks', () => ({ default: { useButtonScale: () => 1 } }))
vi.mock('../legacy/src/components/ui/tooltip', () => {
  const Wrapper = ({ children }: { children: ReactNode }) => children
  return { Tooltip: Wrapper, TooltipContent: Wrapper, TooltipTrigger: Wrapper, TooltipProvider: Wrapper }
})
vi.mock('../legacy/src/components/canvasFlow/components/CanvasAssetPreview', () => ({
  default: ({ visible, initialIndex }: { visible: boolean; initialIndex: number }) => visible ? createElement('div', { 'data-preview-index': initialIndex }) : null,
}))
vi.mock('../legacy/src/components/common/fileControl/VideoPlayer', () => ({ default: ({ onPreview }: { onPreview: () => void }) => createElement('button', { onClick: onPreview }, '视频预览') }))
vi.mock('../legacy/src/utils', () => ({ compressImage: (url: string) => url, downloadFile: vi.fn() }))
import ProductList from '../legacy/src/components/canvasFlow/components/nodeControl/ProductList'

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  fixture.onSet.mockReset(); fixture.onParent.mockReset()
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove() })

async function render(canSet: boolean, type: 'image' | 'video' = 'image') {
  await act(async () => root.render(createElement('div', { onClick: fixture.onParent }, createElement(ProductList, {
    list: [{ value: 'https://assets.example/second.png' }], previewUrls: ['https://assets.example/main.png', 'https://assets.example/second.png'],
    nodeId: 'node', onSet: fixture.onSet, type, canSet,
  }))))
}

it.each(['image', 'video'] as const)('allows %s result selection only when authorized and keeps the node selected', async (type) => {
  await render(true, type)
  const button = Array.from(container.querySelectorAll('button')).find(element => element.textContent?.startsWith('设为主'))
  expect(button).toBeDefined()
  await act(async () => button!.click())
  expect(fixture.onSet).toHaveBeenCalledWith('https://assets.example/second.png')
  expect(fixture.onParent).not.toHaveBeenCalled()
  await render(false, type)
  expect(Array.from(container.querySelectorAll('button')).some(element => element.textContent?.startsWith('设为主'))).toBe(false)
})

it('keeps image preview available without edit permission and selects the matching result', async () => {
  await render(false)
  await act(async () => container.querySelector('img')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(container.querySelector('[data-preview-index]')?.getAttribute('data-preview-index')).toBe('1')
  expect(fixture.onParent).not.toHaveBeenCalled()
})
