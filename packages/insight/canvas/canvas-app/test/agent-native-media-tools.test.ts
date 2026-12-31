// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import type { Node } from '@xyflow/react'
import type { CollaborationView } from '../src/collaboration/view'

const f = vi.hoisted(() => ({
  audioBlob: vi.fn(),
  exportSession: vi.fn(),
  exportSave: vi.fn(),
  current: vi.fn(),
  activity: vi.fn(),
  change: vi.fn(),
  source: vi.fn(),
  reorder: vi.fn(),
  process: vi.fn(),
  video: vi.fn(),
  director: vi.fn(),
  sources: { images: [{ value: 'https://example.test/image.png' }], videos: [{ value: 'https://example.test/video.mp4' }], mediaByTypeCounts: { videos: 1 },
    audios: [{ value: 'https://example.test/audio.wav' }], mediaInputs: [{ kind: 'image', edgeId: 'edge1', value: 'image', title: 'image' }] },
  state: { selectedId: 'node', locked: true, connected: true, canExecute: true } }))
vi.mock('@xyflow/react', () => ({ NodeToolbar: ({ children }: { children: ReactNode }) => createElement('section', null, children), Position: { Bottom: 'bottom' } }))
vi.mock('@/store/flowStore', () => { const useFlowStore = Object.assign((select: (state: object) => unknown) => select({ nodes: [], edges: [], canvasId: '1' }), { getState: () => ({ nodes: [], edges: [] }) }); return { useFlowStore } })
vi.mock('@/components/canvasFlow/utils/util', () => ({ default: { getSourceMap: () => f.sources } }))
vi.mock('@/components/canvasFlow/components/CanvasAssetPreview', () => ({ default: () => null }))
vi.mock('@/components/canvasFlow/components/nodeControl/ToolCornerActionButton', () => ({ default: () => null }))
vi.mock('@/components/canvasFlow/components/nodeControl/ToolContent', () => ({ default: () => createElement('div', null, '输入素材') }))
vi.mock('@/components/common/fileControl/AudioPlayer', () => ({ default: () => createElement('span', null, '音频') }))
vi.mock('@/components/common/fileControl/VideoPlayer', () => ({ default: () => createElement('span', null, '视频') }))
vi.mock('@/components/canvasFlow/components/toolControl/AudioClip', () => ({
  getAudioDuration: async () => 12, clipAudioFromUrl: f.audioBlob,
  AudioClipBar: ({ onSave }: { onSave: (a: number, b: number) => void }) => createElement('button', { onClick: () => onSave(1, 5) }, '保存音频范围'),
}))
vi.mock('@/components/canvasFlow/components/toolControl/VideoClip', () => ({
  VideoClipBar: ({ onSave }: { onSave: (a: number, b: number) => void }) => createElement('button', { onClick: () => onSave(2, 6) }, '保存视频范围'),
}))
vi.mock('@/utils/mediaDuration', () => ({ getVideoDurationFromUrl: async () => 10 }))
vi.mock('@/components/canvasFlow/customNode/tool/imageLipSync/ImageLipSyncPromptModel', () => ({ default: ({ collaborative, onParamsChange }: { collaborative: boolean; onParamsChange: (v: object) => void }) => createElement('button', { onClick: () => onParamsChange({ resolution: '1080p' }) }, collaborative ? '口型' : '个人口型') }))
vi.mock('@/components/canvasFlow/customNode/tool/poseTransfer/PoseTransferPromptModel', () => ({ default: ({ collaborative, onParamsChange, onMediaOrderChange }: { collaborative: boolean; onParamsChange: (v: object) => void; onMediaOrderChange: (v: object[]) => void }) => createElement('div', null,
  createElement('button', { onClick: () => onParamsChange({ aspect_ratio: '16:9' }) }, collaborative ? '姿势' : '个人姿势'),
  createElement('button', { onClick: () => onMediaOrderChange(f.sources.mediaInputs) }, '调整顺序')) }))
vi.mock('../src/collaboration/videoProcess/VideoProcessControl', () => ({ VideoProcessControl: ({ open, disabled, canExecute, single }: {
  open: () => void
  disabled: boolean
  canExecute: boolean
  single: boolean
}) => createElement('button', { onClick: open, disabled, 'data-execute': String(canExecute), 'data-single': String(single) }, '视频处理') }))
vi.mock('../src/collaboration/videoEditor/VideoEditorControl', () => ({ VideoEditorControl: ({ open }: { open: () => void }) => createElement('button', { onClick: open }, '音视频剪辑') }))
vi.mock('../src/collaboration/directorDesk/DirectorDeskControl', () => ({ DirectorDeskControl: ({ open }: { open: () => void }) => createElement('button', { onClick: open }, '导演台') }))
vi.mock('../src/collaboration/videoEditor/load', () => ({ loadVideoEditor: vi.fn() }))
vi.mock('../src/collaboration/directorDesk/load', () => ({ loadDirectorDesk: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
import toolStyles from '@/components/canvasFlow/customNode/tool/index.module.less'
import { NativeMediaTools } from '../src/collaboration/NativeMediaTools'

const view = {
  getState: () => f.state,
  graph: { edit: () => ({ save: f.reorder }) },
  editors: { videoProcess: f.process, videoEditor: f.video, directorDesk: f.director, imageExport: f.exportSession },
} as CollaborationView
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const render = async (type: string, editable = true, value = '') => {
  const node = { id: 'node', type, position: { x: 0, y: 0 }, selected: true, data: { value, params: {}, taskInfo: {} } } satisfies Node
  await act(async () => root.render(createElement(NativeMediaTools, { node, editable, change: f.change, view, onTryConnect: f.source })))
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks(); f.state = { selectedId: 'node', locked: true, connected: true, canExecute: true }
  f.current.mockReturnValue(true); f.audioBlob.mockResolvedValue(new Blob(['audio'], { type: 'audio/wav' })); f.exportSave.mockResolvedValue('ok')
  f.exportSession.mockResolvedValue({ isCurrent: f.current, recordActivity: f.activity, save: f.exportSave })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it('uses the collaborative native prompts and current node lock for changes', async () => {
  await render('imageLipSyncTool')
  await act(async () => host.querySelector('button')!.click())
  expect(f.change).toHaveBeenCalledWith({ resolution: '1080p' })
  f.state.locked = false
  await act(async () => host.querySelector('button')!.click())
  expect(f.change).toHaveBeenCalledTimes(1)
})

it('commits native input ordering via the selected tool edit', async () => {
  f.reorder.mockResolvedValue([])
  await render('poseTransVideoTool')
  const button = [...host.querySelectorAll('button')].find(item => item.textContent === '调整顺序')!
  await act(async () => button.click())
  expect(f.reorder).toHaveBeenCalledWith({ type: 'reorderInputs', id: 'node', edgeIds: ['edge1'] })
})

it.each([['videoProcessTool', '视频处理', f.process], ['videoEditorTool', '音视频剪辑', f.video], ['directorDeskTool', '导演台', f.director]] as const)('opens the existing %s session', async (type, label, open) => {
  await render(type)
  const button = [...host.querySelectorAll('button')].find(item => item.textContent === label)!
  await act(async () => button.click())
  expect(open).toHaveBeenCalledWith('node')
})

it('keeps the video parameters editable when the source or execution permission is missing', async () => {
  const videos = f.sources.videos.splice(0)
  f.sources.mediaByTypeCounts.videos = 0
  f.state.canExecute = false
  try {
    await render('videoProcessTool')
    const button = [...host.querySelectorAll('button')].find(item => item.textContent === '视频处理')!
    expect(button.disabled).toBe(false)
    expect(button.dataset.execute).toBe('false')
    expect(button.dataset.single).toBe('false')
  } finally {
    f.sources.videos.push(...videos)
    f.sources.mediaByTypeCounts.videos = 1
  }
})

it('cuts audio locally and publishes the result through the original collaborative session', async () => {
  await render('audioClipTool')
  await act(async () => host.querySelector('button')!.click())
  expect(f.change).toHaveBeenCalledWith({ audioStartSecond: 1, audioEndSecond: 5 })
  expect(f.exportSession).toHaveBeenCalledWith('node')
  expect(f.audioBlob).toHaveBeenCalledWith('https://example.test/audio.wav', 1, 5)
  expect(f.exportSave).toHaveBeenCalledWith(expect.objectContaining({ type: 'audio/wav' }))
})

it('discards the audio file if the original lock expires while decoding', async () => {
  f.audioBlob.mockImplementation(async () => { f.current.mockReturnValue(false); return new Blob(['audio']) })
  await render('audioClipTool')
  await act(async () => host.querySelector('button')!.click())
  expect(f.exportSave).not.toHaveBeenCalled()
})

it('does not upload the audio result after the input changes during decoding', async () => {
  const original = f.sources.audios[0].value
  f.audioBlob.mockImplementation(async () => { f.sources.audios[0].value = 'https://example.test/changed.wav'; return new Blob(['audio']) })
  try {
    await render('audioClipTool')
    await act(async () => host.querySelector('button')!.click())
    expect(f.exportSave).not.toHaveBeenCalled()
  } finally { f.sources.audios[0].value = original }
})

it('keeps shared prompt parameters read-only until the tool has the lock', async () => {
  await render('imageLipSyncTool', false)
  expect(host.querySelector('fieldset')?.disabled).toBe(true)
  await act(async () => host.querySelector('button')!.click())
  expect(f.change).not.toHaveBeenCalled()
})

it('requires an explicit action to clear the selected people before recognition', async () => {
  const node = { id: 'node', type: 'imageLipSyncTool', position: { x: 0, y: 0 }, selected: true,
    data: { params: { mode: 'multiple', selectedCharacterIndexes: [0, 1] }, taskInfo: {} } } satisfies Node
  await act(async () =>
    root.render(
      createElement(NativeMediaTools, { node, editable: true, change: f.change, view, onTryConnect: f.source }),
    ),
  )
  expect(f.change).not.toHaveBeenCalled()
  const clear = [...host.querySelectorAll('button')].find(button => button.textContent === '清空已选人物')!
  await act(async () => clear.click())
  expect(f.change).toHaveBeenCalledWith({ selectedCharacterIndexes: [] })
})

it.each(['videoEditorTool', 'directorDeskTool'])('uses the tool background only while %s has no output', async (type) => {
  await render(type)
  expect(host.firstElementChild?.classList.contains(toolStyles.tool)).toBe(true)
  await render(type, true, 'https://example.test/output')
  expect(host.firstElementChild?.classList.contains(toolStyles.tool)).toBe(false)
})
