// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createVideoDraft } from '../src/collaboration/videoEditor/draft'
import type { VideoEditorProject, VideoEditorSession } from '../src/collaboration/videoEditor/session'

const session = (actor = '2', environment = 'test'): VideoEditorSession => ({
  canvasId: '1', nodeId: 'editor', actorUserId: actor, environment, isOwner: true, initialMedia: [],
  assertActive: vi.fn(), recordActivity: vi.fn(), subscribe: () => () => {},
  getProject: vi.fn(), saveProject: vi.fn(), upload: vi.fn(), attachExport: vi.fn(),
})
const content = (name: string) => ({
  document: { schemaVersion: 1, metadata: { name }, settings: { fps: 30, canvasWidth: 1920, canvasHeight: 1080 },
    currentSceneId: 'scene', clips: [], scenes: [{ id: 'scene', name: '主场景',
      tracks: { main: { id: 'main', elements: [] }, overlay: [], audio: [] } }] },
  mediaRefs: [],
})
const project = (name: string, updatedAt = '1'): VideoEditorProject => ({
  canvasId: '1', nodeId: 'editor', createdAt: '1', updatedAt, ...content(name),
})
afterEach(() => localStorage.clear())

it('retains the current draft and only offers automatic restoration against the same cloud project', () => {
  const first = createVideoDraft(session(), localStorage)
  expect(first.prepare(project('云端'))).toEqual([])
  first.write(content('草稿'))
  first.close()
  const reopened = createVideoDraft(session(), localStorage)
  expect(reopened.prepare(project('云端'))).toMatchObject([{ matches: true, draft: { document: { metadata: { name: '草稿' } } } }])
  expect(createVideoDraft(session('3'), localStorage).prepare(project('云端'))).toEqual([])
  expect(createVideoDraft(session('2', 'production'), localStorage).prepare(project('云端'))).toEqual([])
  expect(createVideoDraft(session(), localStorage).prepare(project('远端', '2'))).toMatchObject([{ matches: false }])
})

it('keeps changes made during a save and rebases only after its confirmed response', () => {
  const first = createVideoDraft(session(), localStorage)
  first.prepare(project('云端'))
  first.write(content('第一版'))
  const sent = first.generation()
  first.write(content('第二版'))
  first.saved(project('第一版', '2'), sent)
  const second = createVideoDraft(session(), localStorage)
  const entry = second.prepare(project('第一版', '2'))[0]
  expect(entry).toMatchObject({ matches: true, draft: { document: { metadata: { name: '第二版' } } } })
  second.select(entry)
  first.write(content('旧窗口'))
  expect(second.prepare(project('第一版', '2'))).toMatchObject([{ draft: { document: { metadata: { name: '旧窗口' } } } }])
  second.write(content('第二版'))
  second.saved(project('第二版', '3'), second.generation())
  expect(createVideoDraft(session(), localStorage).prepare(project('第二版', '3'))).toMatchObject([{ draft: { document: { metadata: { name: '旧窗口' } } } }])
})

it('does not discard a draft that changed while the recovery dialog was open', () => {
  const first = createVideoDraft(session(), localStorage)
  first.prepare(null); first.write(content('第一版'))
  const other = createVideoDraft(session(), localStorage)
  const pending = other.prepare(null)[0]
  first.write(content('第二版'))
  expect(() => other.select(pending)).toThrow('草稿已变化')
  other.discard(pending)
  expect(other.prepare(null)).toMatchObject([{ draft: { document: { metadata: { name: '第二版' } } } }])
})

it('keeps a newer draft when an older asynchronous serialization starts its host save later', () => {
  const first = createVideoDraft(session(), localStorage)
  first.prepare(project('云端'))
  first.write(content('用户的新修改'))
  const generation = first.saving(content('旧序列化'))
  first.saved(project('旧序列化', '2'), generation)
  expect(createVideoDraft(session(), localStorage).prepare(project('旧序列化', '2')))
    .toMatchObject([{ matches: true, draft: { document: { metadata: { name: '用户的新修改' } } } }])
})

it('ignores repeated observations of a saved timeline during and after a save', () => {
  const first = createVideoDraft(session(), localStorage)
  first.prepare(project('云端'))
  const sent = first.saving(content('剪辑'))
  const seen = content('剪辑')
  Object.assign(seen.document.metadata, { durationMs: 2000 })
  Object.assign(seen.document.scenes[0], { updatedAt: '2' })
  first.write(seen)
  expect(first.generation()).toBe(sent)
  first.saved(project('剪辑', '2'), sent)
  first.write(seen)
  expect(first.hasPending()).toBe(false)
  expect(localStorage.length).toBe(0)
})

it('ignores the per-open project ID but keeps a changed timeline track ID', () => {
  const timeline = (id: string) => {
    const value = content('剪辑')
    const opencutSerialized = { metadata: { id }, scenes: value.document.scenes }
    return { ...value, document: { ...value.document, opencutSerialized } }
  }
  const cloud = { ...project('剪辑'), ...timeline('previous-window') }
  const first = createVideoDraft(session(), localStorage)
  first.prepare(cloud)
  const current = timeline('new-window')
  first.write(current)
  expect(first.hasPending()).toBe(false)
  current.document.scenes[0].tracks.main.id = 'another-track'
  first.write(current)
  expect(createVideoDraft(session(), localStorage).prepare(cloud)).toHaveLength(1)
})

it('hides matching legacy drafts without removing another window’s record or hiding changed media', () => {
  const other = createVideoDraft(session(), localStorage)
  other.prepare(null)
  other.write(content('剪辑'))
  const first = createVideoDraft(session(), localStorage)
  expect(first.prepare(project('剪辑'))).toEqual([])
  expect(other.hasPending()).toBe(true)
  other.write({ ...content('剪辑'), mediaRefs: [{ id: 'image', mediaType: 'image', url: 'https://example.test/image' }] })
  expect(first.prepare(project('剪辑'))).toHaveLength(1)
})

it('retains a revert to the original cloud timeline while a different edit is saving', () => {
  const first = createVideoDraft(session(), localStorage)
  first.prepare(project('原版'))
  const sent = first.saving(content('改版'))
  first.write(content('原版'))
  first.saved(project('改版', '2'), sent)
  expect(createVideoDraft(session(), localStorage).prepare(project('改版', '2')))
    .toMatchObject([{ matches: true, draft: { document: { metadata: { name: '原版' } } } }])
})

it('keeps simultaneous windows in separate records when one is confirmed or discarded', () => {
  const a = createVideoDraft(session(), localStorage)
  const b = createVideoDraft(session(), localStorage)
  a.prepare(null); b.prepare(null)
  a.write(content('窗口 A')); b.write(content('窗口 B'))
  const entries = createVideoDraft(session(), localStorage).prepare(null)
  expect(entries).toHaveLength(2)
  a.saved(project('窗口 A'), a.generation())
  const remaining = createVideoDraft(session(), localStorage).prepare(project('窗口 A'))
  expect(remaining).toHaveLength(1)
  expect(remaining[0]).toMatchObject({ matches: false, draft: { document: { metadata: { name: '窗口 B' } } } })
  a.discard(entries.find(item => item.draft.document.metadata.name === '窗口 A')!)
  expect(createVideoDraft(session(), localStorage).prepare(null)).toHaveLength(1)
})
