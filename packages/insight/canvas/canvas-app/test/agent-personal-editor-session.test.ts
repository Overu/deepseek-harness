import { beforeEach, describe, expect, it, vi } from 'vitest'

const { fixtures } = vi.hoisted(() => ({ fixtures: { node: { id: 'desk', type: 'directorDeskTool', data: { params: {} as Record<string, unknown> } }, user: '42', binding: {} as any, request: vi.fn(), partial: vi.fn(), update: vi.fn() } }))
vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => fixtures.binding }))
vi.mock('../src/request', () => ({ request: fixtures.request }))
import { personalDirectorSession, personalVideoSession } from '../legacy/src/components/canvasFlow/customNode/tool/PersonalLocalEditor'

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) })
  fixtures.user = '42'
  fixtures.node = { id: 'desk', type: 'directorDeskTool', data: { params: {} } }
  fixtures.partial.mockReset().mockResolvedValue(undefined)
  fixtures.update.mockReset()
  fixtures.request.mockReset()
  const state = { canvasId: '17', readOnly: false, versionConflict: false, nodes: [fixtures.node], actions: { partialUpdate: fixtures.partial, updateNodeData: fixtures.update } }
  fixtures.binding = { canvasId: '17', store: { getState: () => state, subscribe: () => () => {} } }
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ userId: '42', environment: 'test' }) })))
})

describe('personal editor sessions', () => {
  it('refuses a director project with unknown curves before opening', async () => {
    fixtures.node.data.params.directorProject = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: { encoding: 'compact-v2' } }
    await expect(personalDirectorSession('desk')).rejects.toThrow('导演台工程格式不受支持')
    expect(fixtures.partial).not.toHaveBeenCalled()
  })

  it('saves a supported director project with the current canvas and preserves sibling parameters', async () => {
    fixtures.node.data.params.other = 'keep'
    const session = await personalDirectorSession('desk')
    const project = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: null }
    await session.saveProject(project as never)
    expect(fixtures.partial).toHaveBeenCalledWith('17', { updateNodes: [{ id: 'desk', data: { params: { other: 'keep', directorProject: project } } }] }, undefined, '42', 'test')
    expect(fixtures.update).toHaveBeenCalledOnce()
  })

  it('blocks reopening a director project after an unconfirmed save', async () => {
    fixtures.partial.mockRejectedValue(new Error('connection lost'))
    const session = await personalDirectorSession('desk')
    const project = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: null }
    await expect(session.saveProject(project as never)).rejects.toThrow('connection lost')
    await expect(personalDirectorSession('desk')).rejects.toThrow('保存结果未确认')
    expect(fixtures.partial).toHaveBeenCalledOnce()
  })

  it('clears a director save marker when the server rejects the write', async () => {
    fixtures.partial.mockRejectedValue(Object.assign(new Error('denied'), { requestPhase: 'rejected' }))
    const session = await personalDirectorSession('desk')
    const project = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: null }
    await expect(session.saveProject(project as never)).rejects.toThrow('denied')
    await expect(personalDirectorSession('desk')).resolves.toBeDefined()
  })

  it('rejects a changed login before project persistence', async () => {
    const session = await personalDirectorSession('desk')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ userId: '43', environment: 'test' }) })))
    const project = { document: { type: 'director', content: { version: 1, nodes: [], environment: {} } }, curves: null }
    await expect(session.saveProject(project as never)).rejects.toThrow('登录账号已变化')
    expect(fixtures.partial).not.toHaveBeenCalled()
  })

  it('binds the video project request to the verified desktop account', async () => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    fixtures.request.mockResolvedValue({ code: 'SUCCESS', data: null })
    await expect(session.getProject()).resolves.toBeNull()
    expect(fixtures.request).toHaveBeenCalledWith('game-ai-editor-center/api/editor-project/get', { canvasId: '17', nodeId: 'desk' },
      expect.objectContaining({ headers: { 'x-canvas-actor': '42', 'x-canvas-environment': 'test' } }))
  })

  it('does not treat a malformed project response as an empty timeline', async () => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    fixtures.request.mockResolvedValue({ code: 'SUCCESS' })
    await expect(session.getProject()).rejects.toThrow('剪辑工程响应无效')
  })

  it('requires a confirmed video project save before reopening after a lost response', async () => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    fixtures.request.mockRejectedValueOnce(new Error('connection lost'))
    await expect(session.saveProject({ document: {} as never, mediaRefs: [] })).rejects.toThrow('connection lost')
    const reopened = await personalVideoSession('desk', [])
    fixtures.request.mockResolvedValueOnce({ code: 'SUCCESS', data: null })
    await expect(reopened.getProject()).rejects.toThrow('保存结果未确认')
  })

  it('fails before any upload while personal export is unavailable', async () => {
    fixtures.node.type = 'videoEditorTool'
    const session = await personalVideoSession('desk', [])
    await expect(session.upload(new File(['x'], 'x.mp4', { type: 'video/mp4' }))).rejects.toThrow('导出尚不可用')
    expect(fixtures.request).not.toHaveBeenCalled()
  })
})
