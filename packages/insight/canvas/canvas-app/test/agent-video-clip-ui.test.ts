// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CollaborationView } from '../src/collaboration/view'
const f = vi.hoisted(() => ({
  connected: true,
  session: {
    pending: true,
    isCurrent: vi.fn(() => true),
    matches: vi.fn(() => true),
    resume: vi.fn(),
    discard: vi.fn(),
    save: vi.fn(),
    recordActivity: vi.fn(),
  },
  open: vi.fn(),
  clip: vi.fn(),
  error: vi.fn(),
}))
vi.mock('@/store/flowStore', () => ({ useFlowStore: (selector: (value: object) => unknown) => selector({ nodes: [], edges: [] }) }))
vi.mock('@/components/canvasFlow/utils/util', () => ({ default: { getSourceMap: () => ({ videos: f.connected ? [{ value: 'https://example.test/input.mp4' }] : [] }) } }))
vi.mock('@xyflow/react', () => ({ NodeToolbar: ({ children }: { children: React.ReactNode }) => children, Position: { Bottom: 'bottom' } }))
vi.mock('@/components/common/fileControl/VideoPlayer', () => ({ default: () => null }))
vi.mock('@/components/canvasFlow/components/nodeControl/ToolContent', () => ({ default: () => null }))
vi.mock('@/components/canvasFlow/components/toolControl/VideoClip', () => ({ MIN_CLIP_DURATION: 2, VideoClipBar: ({ onSave, permissionDisabled }: { onSave(a: number, b: number): void; permissionDisabled: boolean }) => createElement('button', { disabled: permissionDisabled, onClick: () => onSave(1, 4) }, '裁切') }))
vi.mock('@/utils/mediaDuration', () => ({ getVideoDurationFromUrl: async () => 10 }))
vi.mock('@/utils/videoClip', () => ({ clipVideo: f.clip, getClipFileExtension: () => 'mp4', getClipMimeType: () => 'video/mp4' }))
vi.mock('sonner', () => ({ toast: { error: f.error } }))
import { CollaborativeVideoClip } from '../src/collaboration/videoClip'
let root: ReturnType<typeof createRoot>, host: HTMLDivElement
const view = { editors: { videoExport: f.open }, graph: { flushParameters: vi.fn() } } as CollaborationView
const render = (selected: boolean, editable = true) => root.render(createElement(CollaborativeVideoClip, { node: { id: 'n', selected, type: 'videoClipTool', position: { x: 0, y: 0 }, data: {} }, editable, view, change: vi.fn(), onTryConnect: vi.fn() }))
const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent === name)!
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks(); f.connected = true; f.session.pending = true; f.session.isCurrent.mockReturnValue(true); f.open.mockResolvedValue(f.session); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })
it('opens recovery on selection, clears a lost grant, and acquires a fresh session after reselection', async () => {
  await act(async () => render(false)); expect(f.open).not.toHaveBeenCalled()
  await act(async () => render(true)); expect(button('继续恢复')).toBeTruthy(); expect(f.clip).not.toHaveBeenCalled()
  await act(async () => render(true, false)); expect(button('继续恢复')).toBeFalsy()
  await act(async () => render(true)); expect(f.open).toHaveBeenCalledTimes(2); expect(button('继续恢复')).toBeTruthy()
})
it('keeps recovery visible and reports a failed discard', async () => {
  f.session.discard.mockImplementation(() => { throw new Error('保存状态未知') })
  await act(async () => render(true)); await act(async () => button('放弃恢复').click()); await act(async () => button('确认放弃').click())
  expect(f.error).toHaveBeenCalled(); expect(button('继续恢复')).toBeTruthy()
})
it('refuses to process when saved input or range differs', async () => {
  f.session.pending = false; f.session.matches.mockReturnValue(false)
  await act(async () => render(true)); await act(async () => button('裁切').click())
  expect(f.clip).not.toHaveBeenCalled(); expect(f.error).toHaveBeenCalled()
})
it('disables discarding while a recovery request is running', async () => {
  let finish!: () => void
  f.session.resume.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve }))
  await act(async () => render(true)); await act(async () => button('放弃恢复').click())
  await act(async () => button('继续恢复').click())
  expect(button('确认放弃').disabled).toBe(true)
  expect(button('取消').disabled).toBe(true)
  await act(async () => finish())
  expect(button('继续恢复')).toBeFalsy()
})

it('keeps recovery accessible when a collaborator removes the input video', async () => {
  f.connected = false
  await act(async () => render(true))
  expect(button('放弃恢复')).toBeTruthy()
  expect(button('裁切')).toBeFalsy()
})
