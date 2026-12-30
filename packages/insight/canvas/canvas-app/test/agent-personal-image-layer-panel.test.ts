// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LayerPromptEditorHandle } from '../src/collaboration/imageLayerControls/LayerPromptEditor'

const fixture = vi.hoisted(() => ({ cost: vi.fn(), send: vi.fn() }))
vi.mock('../src/request', () => ({ request: fixture.cost }))
vi.mock('@/components/canvasFlow/components/promptControl/SendButton', () => ({
  default: (props: { allowSend: boolean; caculatePoint: number; onClick(): void }) =>
    createElement('button', { 'aria-label': '发送', disabled: !props.allowSend, onClick: props.onClick }, String(props.caculatePoint)),
}))
vi.mock('../src/collaboration/imageLayerControls/LayerPromptEditor', () => ({ default: () => createElement('div', null, 'editor') }))
import { PersonalImageLayerPanel } from '../src/collaboration/PersonalImageLayerPanel'

const source = { sourceImage: 'https://example.test/input.png', width: 1200, height: 800, shortside: 800 }
const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '主体' }] }] }
let host: HTMLElement
let root: ReturnType<typeof createRoot>
let client: QueryClient
let editor: { current: LayerPromptEditorHandle | null }
function render() {
  root.render(createElement(QueryClientProvider, { client, children: createElement(PersonalImageLayerPanel, {
    actor: { userId: '42', environment: 'test' }, source, doc, editor, disabled: false, running: false, activeRegionId: null,
    onActiveRegionChange: vi.fn(), onDocChange: vi.fn(), onRun: fixture.send,
  }) as ReactNode }))
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  editor = { current: { getDoc: () => doc, flush: async () => true } as LayerPromptEditorHandle }
  fixture.cost.mockReset().mockResolvedValue({ code: 'SUCCESS', data: 23 })
  fixture.send.mockReset().mockResolvedValue(undefined)
})
afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  host.remove()
  vi.unstubAllGlobals()
})
it('quotes the current model and submits the flushed prompt and source', async () => {
  await act(async () => render())
  await vi.waitFor(() => expect(host.querySelector('button')?.disabled).toBe(false))
  expect(fixture.cost).toHaveBeenCalledWith('order-server/api/cost/externalTask',
    { type: 'IMAGE_LAYERING', modelId: 'decompose-1.0-flash', numLayers: 8, resolution: '1K' },
    expect.objectContaining({ headers: { 'x-canvas-actor': '42', 'x-canvas-environment': 'test' } }))
  await act(async () => host.querySelector('button')!.click())
  expect(fixture.send).toHaveBeenCalledWith(expect.objectContaining({ sourceImage: source.sourceImage, modelId: 'decompose-1.0-flash', mode: 'PROMPT_LAYERING' }), '主体')
})
it('does not submit when the price request fails', async () => {
  fixture.cost.mockRejectedValue(new Error('unavailable'))
  await act(async () => render())
  await vi.waitFor(() => expect(host.textContent).toContain('无法获取赛点报价'))
  expect(host.querySelector<HTMLButtonElement>('[aria-label="发送"]')?.disabled).toBe(true)
  expect(fixture.send).not.toHaveBeenCalled()
})
