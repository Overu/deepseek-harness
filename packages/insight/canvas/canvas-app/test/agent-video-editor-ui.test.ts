// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { VideoEditorControl } from '../src/collaboration/videoEditor/VideoEditorControl'
import { deferCanvasInput } from '../src/collaboration/historyControls'
import type { VideoEditorDocument, VideoEditorMedia, VideoEditorModalProps, VideoEditorSession } from '../src/collaboration/videoEditor/session'

let container: HTMLDivElement, root: ReturnType<typeof createRoot>, notify: () => void, owned: boolean
let modal: VideoEditorModalProps | undefined
let capture: ((value: { document: VideoEditorDocument; mediaRefs: VideoEditorMedia[] }) => void) | undefined
const arm = vi.fn()
const session: VideoEditorSession = {
  canvasId: '1', nodeId: 'editor', actorUserId: '2', environment: 'test', isOwner: true, initialMedia: [],
  recordActivity: vi.fn(),
  assertActive: () => { if (!owned) throw new Error('编辑锁已失效') },
  subscribe: (listener) => { notify = listener; return () => {} },
  getProject: async () => null, saveProject: async value => value,
  upload: async () => 'https://example.test/result', attachExport: vi.fn(async () => {}),
}
const open = vi.fn(async () => session)
const load = vi.fn(async () => ({ observeDraft: (_project: string, _media: VideoEditorMedia[], onChange: typeof capture) => {
  capture = onChange
  return { arm, capture: vi.fn(), dispose: vi.fn() }
}, VideoEditorModal: (props: VideoEditorModalProps) => {
  modal = props
  return createElement('div', { role: 'dialog' }, '剪辑编辑器')
} }))
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('crypto', { randomUUID: () => webcrypto.randomUUID(),
    subtle: { digest: async () => new Uint8Array(32).buffer } })
  vi.clearAllMocks()
  owned = true; modal = undefined; capture = undefined
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  await act(async () => root.render(createElement(VideoEditorControl, { open, load })))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); localStorage.clear(); vi.unstubAllGlobals() })
const openEditor = async () => {
  await act(async () => { container.querySelector('button')!.click() })
}

it('opens only after loading the module and acquiring the active lease', async () => {
  await openEditor()
  expect(load).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledOnce()
  expect(container.querySelector('[role=dialog]')?.textContent).toBe('剪辑编辑器')
  expect(document.body.querySelector('[role=dialog][data-state=open][data-canvas-ignore-drop=true]')).not.toBeNull()
  expect(deferCanvasInput(document.body)).toBe(true)
  expect(modal).toMatchObject({ canvasId: '1', nodeId: 'editor', initialMedia: [] })
  await act(async () => { await modal!.bridge.uploadExport(new Blob(['file']), { filename: 'test.mp4', mediaType: 'video' }) })
  expect(session.attachExport).toHaveBeenCalledWith({ url: 'https://example.test/result', mediaType: 'video' })
})

it('retains the editor under a read-only warning and rejects old host operations when the lease is lost', async () => {
  await openEditor()
  const bridge = modal!.bridge
  owned = false
  await act(async () => notify())
  expect(container.querySelector('[role=dialog]')).not.toBeNull()
  expect(document.body.querySelector('[role=alertdialog]')).not.toBeNull()
  expect(deferCanvasInput(document.body)).toBe(true)
  expect(container.querySelector('[role=alert]')?.textContent).toContain('编辑锁已失效')
  await expect(bridge.getProject({ canvasId: '1', nodeId: 'editor' })).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
  await act(async () => (document.body.querySelector('[role=alertdialog] button') as HTMLButtonElement).click())
  expect(container.querySelector('[role=dialog]')).toBeNull()
})

it('reports a missing module without acquiring a node lease', async () => {
  load.mockRejectedValueOnce(new Error('编辑器不可用'))
  await openEditor()
  expect(open).not.toHaveBeenCalled()
  expect(container.querySelector('[role=alert]')?.textContent).toContain('编辑器不可用')
})

it('does not mount an empty editor when an existing project cannot be read', async () => {
  const getProject = vi.spyOn(session, 'getProject').mockRejectedValueOnce(new Error('工程读取失败'))
  try {
    await openEditor()
    expect(container.querySelector('[role=dialog]')).toBeNull()
    expect(container.querySelector('[role=alert]')?.textContent).toContain('工程读取失败')
    expect(modal).toBeUndefined()
  } finally { getProject.mockRestore() }
})

it('restores a local draft only after a user selects it', async () => {
  await openEditor()
  const draftDocument = { schemaVersion: 1, metadata: { name: '保留草稿' },
    settings: { fps: 30, canvasWidth: 1920, canvasHeight: 1080 }, currentSceneId: 'scene', clips: [],
    scenes: [{ id: 'scene', name: '主场景', tracks: { main: { id: 'main', elements: [] }, overlay: [], audio: [] } }] }
  await act(async () => capture!({ document: draftDocument, mediaRefs: [] }))
  await act(async () => modal!.onClose())
  await openEditor()
  expect(document.body.querySelector('[aria-label=恢复剪辑草稿]')?.textContent).toContain('尚未保存')
  expect(container.querySelector('[role=dialog]')).toBeNull()
  const button = [...document.body.querySelectorAll('button')].find(item => item.textContent === '恢复此草稿')!
  await act(async () => button.click())
  await expect(modal!.bridge.getProject({ canvasId: '1', nodeId: 'editor' })).resolves.toMatchObject({ document: draftDocument })
})

it('records actual pointer activity in the original lease', async () => {
  await openEditor()
  await act(async () => container.querySelector('[role=dialog]')!.dispatchEvent(new Event('pointerdown', { bubbles: true })))
  expect(arm).toHaveBeenCalledOnce()
  expect(session.recordActivity).toHaveBeenCalledOnce()
})

it('stops writes and presents a close action if the baseline editor fails to load the project', async () => {
  const save = vi.spyOn(session, 'saveProject')
  try {
    await openEditor()
    const bridge = modal!.bridge
    const failure = Reflect.get(bridge, 'reportBootFailure')
    await act(async () => failure(new Error('工程无法解析')))
    expect(document.body.querySelector('[aria-label=剪辑工程加载失败]')?.textContent).toContain('未向云端写入空工程')
    await expect(bridge.getProject({ canvasId: '1', nodeId: 'editor' })).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
    expect(save).not.toHaveBeenCalled()
  } finally { save.mockRestore() }
})


it('opens the saved timeline directly after an identical closing capture', async () => {
  const content = { document: { schemaVersion: 1, metadata: { name: '已保存' },
    settings: { fps: 30, canvasWidth: 1920, canvasHeight: 1080 }, currentSceneId: 'scene', clips: [],
    scenes: [{ id: 'scene', name: '主场景', tracks: { main: { id: 'main', elements: [] }, overlay: [], audio: [] } }] }, mediaRefs: [] }
  const project = { canvasId: '1', nodeId: 'editor', createdAt: '1', updatedAt: '2', ...content }
  const save = vi.spyOn(session, 'saveProject').mockResolvedValueOnce(project)
  const get = vi.spyOn(session, 'getProject').mockResolvedValueOnce(null).mockResolvedValue(project)
  try {
    await openEditor()
    await act(async () => {
      await modal!.bridge.saveProject({ canvasId: '1', nodeId: 'editor', ...content })
      capture!(content)
      modal!.onClose()
    })
    await openEditor()
    expect(document.body.querySelector('[aria-label=恢复剪辑草稿]')).toBeNull()
    expect(container.querySelector('[role=dialog]')?.textContent).toBe('剪辑编辑器')
  } finally { save.mockRestore(); get.mockRestore() }
})

it('retains a complete local draft and allows closing after a cloud save fails', async () => {
  const projectDocument = { schemaVersion: 1, metadata: { name: '未保存工程' },
    settings: { fps: 30, canvasWidth: 1920, canvasHeight: 1080 }, currentSceneId: 'scene', clips: [],
    scenes: [{ id: 'scene', name: '主场景', tracks: { main: { id: 'main', elements: [] }, overlay: [], audio: [] } }] }
  const save = vi.spyOn(session, 'saveProject').mockRejectedValueOnce(new Error('网络故障'))
  try {
    await openEditor()
    await act(async () => {
      await expect(modal!.bridge.saveProject({ canvasId: '1', nodeId: 'editor', document: projectDocument, mediaRefs: [] })).rejects.toThrow('网络故障')
    })
    expect(document.body.querySelector('[aria-label=剪辑工程未保存]')).not.toBeNull()
    const close = [...document.body.querySelectorAll('button')].find(button => button.textContent === '保留草稿并关闭')!
    await act(async () => close.click())
    expect(container.querySelector('[role=dialog]')).toBeNull()
    await openEditor()
    expect(document.body.querySelector('[aria-label=恢复剪辑草稿]')?.textContent).toContain('未保存工程')
  } finally { save.mockRestore() }
})
