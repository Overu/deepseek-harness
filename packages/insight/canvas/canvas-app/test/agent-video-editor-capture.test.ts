import { expect, it, vi } from 'vitest'
import { observeVideoDraftWithEditor } from '../src/collaboration/videoEditor/capture'
import type { EditorCoreInstance } from '@ve/core'

it('captures timeline and media changes before asynchronous saves and stops on disposal', () => {
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) }
  let assets: unknown[] = [{ id: 'v', type: 'video', sourceUrl: 'https://example.test/v.mp4', name: '视频' }]
  const editor: EditorCoreInstance = {
    project: { subscribe, getIsLoading: () => false, getActiveOrNull: () => ({
      metadata: { id: 've_1_editor', name: '剪辑', duration: 1 }, version: 31, currentSceneId: 's',
      settings: { fps: { numerator: 30, denominator: 1 }, canvasSize: { width: 1920, height: 1080 } },
    }) },
    scenes: { subscribe, getScenes: () => [{ id: 's', name: '主场景',
      tracks: { main: { id: 'm', elements: [] }, audio: [], overlay: [] } }] },
    timeline: { subscribe },
    media: { subscribe, getAssets: () => assets },
  }
  const save = vi.fn(), error = vi.fn()
  const observer = observeVideoDraftWithEditor(editor, 've_1_editor',
    [{ id: 'missing', url: 'https://example.test/missing.mp4', mediaType: 'video' }], save, error)
  for (const callback of listeners) callback()
  expect(save).not.toHaveBeenCalled()
  observer.arm()
  for (const callback of listeners) callback()
  expect(save).toHaveBeenCalledOnce()
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
    document: expect.objectContaining({ schemaVersion: 1, currentSceneId: 's' }),
    mediaRefs: [expect.objectContaining({ id: 'missing', url: 'https://example.test/missing.mp4' }),
      expect.objectContaining({ id: 'v', mediaType: 'video', url: 'https://example.test/v.mp4' })],
  }))
  assets = [{ id: 'v', type: 'video', url: 'blob:local' }]
  observer.capture()
  expect(error).toHaveBeenCalledOnce()
  expect(save).toHaveBeenCalledOnce()
  observer.dispose()
  expect(listeners.size).toBe(0)
})
