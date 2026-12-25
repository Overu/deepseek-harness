import type { EditorCoreInstance } from '@ve/core'
import { observeMediaRemovals, retainedMedia } from './mediaRemoval'
import { isDocument } from './bridge'
import type { VideoEditorDocument, VideoEditorMedia } from './session'

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Capture the editor's current timeline synchronously before its asynchronous local save. */
export function observeVideoDraftWithEditor(editor: EditorCoreInstance, projectId: string, originalMedia: VideoEditorMedia[],
  onChange: (value: { document: VideoEditorDocument; mediaRefs: VideoEditorMedia[] }) => void,
  onError: (error: unknown) => void) {
  let armed = false
  const capture = () => {
    if (!armed || editor.project.getIsLoading()) return
    try {
      const active = editor.project.getActiveOrNull()
      if (!object(active) || !object(active.metadata) || active.metadata.id !== projectId || !object(active.settings)) return
      const settings = active.settings
      if (!object(settings.canvasSize)) throw new Error('剪辑草稿缺少画布尺寸')
      const fps = object(settings.fps) && typeof settings.fps.numerator === 'number' && typeof settings.fps.denominator === 'number'
        ? settings.fps.numerator / Math.max(1, settings.fps.denominator || 1) : Number(settings.fps) || 30
      const scenes = editor.scenes.getScenes()
      const thumbnail = typeof active.metadata.thumbnail === 'string' &&
        !/^(?:blob|data):/.test(active.metadata.thumbnail) ? active.metadata.thumbnail : undefined
      const serialized = { metadata: { id: active.metadata.id, name: active.metadata.name, thumbnail,
        duration: active.metadata.duration, createdAt: active.metadata.createdAt, updatedAt: active.metadata.updatedAt },
      scenes: scenes.map((scene) => {
        if (!object(scene)) throw new Error('剪辑草稿场景无效')
        if (!object(scene.tracks) || !Array.isArray(scene.tracks.audio)) throw new Error('剪辑草稿音轨无效')
        const audio = scene.tracks.audio.map((track) => {
          if (!object(track) || !Array.isArray(track.elements)) throw new Error('剪辑草稿音轨无效')
          return { ...track, elements: track.elements.map((element) => {
            if (!object(element)) throw new Error('剪辑草稿音频无效')
            const { buffer: _buffer, ...rest } = element
            return rest
          }) }
        })
        return { id: scene.id, name: scene.name, isMain: scene.isMain, tracks: { ...scene.tracks, audio },
          bookmarks: scene.bookmarks, createdAt: scene.createdAt, updatedAt: scene.updatedAt }
      }), currentSceneId: active.currentSceneId, settings, version: active.version, timelineViewState: active.timelineViewState }
      const background = object(settings.background) && settings.background.type === 'color'
        ? { type: 'color', color: settings.background.color } : { type: 'color', color: '#000000' }
      const document: unknown = JSON.parse(JSON.stringify({
        schemaVersion: 1, metadata: { name: active.metadata.name, durationMs: Number(active.metadata.duration) || undefined,
          thumbnailUrl: thumbnail },
        settings: { fps, canvasWidth: settings.canvasSize.width, canvasHeight: settings.canvasSize.height, background },
        currentSceneId: active.currentSceneId, clips: [], scenes: serialized.scenes,
        timelineViewState: active.timelineViewState, opencutSerialized: serialized,
      }))
      if (!isDocument(document)) throw new Error('剪辑草稿格式无法安全恢复')
      const loaded: VideoEditorMedia[] = editor.media.getAssets().map((asset) => {
        if (!object(asset) || typeof asset.id !== 'string' ||
            !['image', 'video', 'audio'].includes(String(asset.type))) throw new Error('剪辑草稿包含无法识别的素材')
        const url = typeof asset.sourceUrl === 'string' && asset.sourceUrl ? asset.sourceUrl : asset.url
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url))
          throw new Error('剪辑草稿含本地素材，请先保存素材后再关闭')
        return { id: asset.id, url, mediaType: asset.type as VideoEditorMedia['mediaType'],
          name: typeof asset.name === 'string' ? asset.name : undefined,
          duration: typeof asset.duration === 'number' ? asset.duration : undefined,
          width: typeof asset.width === 'number' ? asset.width : undefined,
          height: typeof asset.height === 'number' ? asset.height : undefined,
          source: asset.sourceUrl ? 'remote' : 'local' }
      })
      const media = new Map(retainedMedia(projectId, document, originalMedia).map(item => [item.id, item]))
      for (const item of loaded) {
        if (media.has(item.id) && media.get(item.id)?.url !== item.url)
          throw new Error('剪辑素材地址已变化，请先核对原素材')
        media.set(item.id, item)
      }
      onChange({ document, mediaRefs: [...media.values()] })
    } catch (error) { onError(error) }
  }
  const dispose = [observeMediaRemovals(projectId), editor.project.subscribe(capture), editor.scenes.subscribe(capture),
    editor.timeline.subscribe(capture), editor.media.subscribe(capture)]
  return {
    arm() { armed = true },
    capture,
    dispose() { for (const remove of dispose) remove() },
  }
}
