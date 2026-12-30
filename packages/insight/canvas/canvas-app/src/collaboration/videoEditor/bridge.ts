import { retainedMedia } from './mediaRemoval'
import { request } from '../../request'
import { CollaborationError } from '../protocol'
import type { VideoEditorAsset, VideoEditorAssetQuery, VideoEditorBridge, VideoEditorDocument, VideoEditorMedia,
  VideoEditorMediaType, VideoEditorProject, VideoEditorSession } from './session'

type AssetPage = { dataList?: unknown; total?: unknown }
type Source = { type: number; canvasId?: string }
type Progress = { filter: string; nextPage: number; sourcePage: number; seen: Set<string>; duplicates: number; sources: Source[] }

const fail = () => new CollaborationError('INVALID_PROTOCOL', '素材库响应无效，请重试')
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown) => typeof value === 'string' ? value : undefined
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const mediaType = (type: number): VideoEditorMediaType => type === 1 ? 'image' : type === 3 ? 'audio' : 'video'

export const isDocument = (value: unknown): value is VideoEditorDocument => {
  if (!object(value) || !object(value.metadata) || typeof value.metadata.name !== 'string' ||
      !object(value.settings) || ![value.settings.fps, value.settings.canvasWidth, value.settings.canvasHeight]
    .every(item => typeof item === 'number' && Number.isFinite(item) && item > 0) ||
      value.schemaVersion !== 1 || typeof value.currentSceneId !== 'string' || !Array.isArray(value.clips)) return false
  const serialized = value.opencutSerialized
  if (serialized !== undefined && serialized !== null && !object(serialized)) return false
  if (object(serialized) && serialized.version !== undefined &&
      (!Number.isInteger(serialized.version) || Number(serialized.version) > 31 || Number(serialized.version) < 1)) return false
  if (object(serialized) && serialized.scenes !== undefined && !Array.isArray(serialized.scenes)) return false
  if (object(serialized) && serialized.currentSceneId !== undefined && typeof serialized.currentSceneId !== 'string') return false
  if (object(serialized) && serialized.settings !== undefined) {
    const settings = serialized.settings
    if (!object(settings) || !object(settings.canvasSize) ||
        ![settings.canvasSize.width, settings.canvasSize.height].every(item => typeof item === 'number' && Number.isFinite(item) && item > 0))
      return false
  }
  // The editor prefers serialized scenes when present, even when the fallback scenes are usable.
  const scenes = object(serialized) && Array.isArray(serialized.scenes) && serialized.scenes.length
    ? serialized.scenes : value.scenes
  if (!Array.isArray(scenes) || !scenes.length) return false
  const track = (item: unknown) => object(item) && typeof item.id === 'string' && Array.isArray(item.elements)
  const currentScene = object(serialized) && serialized.currentSceneId ? serialized.currentSceneId : value.currentSceneId
  return scenes.every(scene => object(scene) && typeof scene.id === 'string' && !!scene.id &&
    typeof scene.name === 'string' && object(scene.tracks) && track(scene.tracks.main) &&
    Array.isArray(scene.tracks.overlay) && scene.tracks.overlay.every(track) &&
    Array.isArray(scene.tracks.audio) && scene.tracks.audio.every(track)) &&
    scenes.some(scene => scene.id === currentScene)
}
export const isMedia = (value: unknown): value is VideoEditorMedia =>
  object(value) && typeof value.id === 'string' && typeof value.url === 'string' && ['image', 'video', 'audio'].includes(String(value.mediaType))

function parseProject(value: unknown, session: VideoEditorSession): VideoEditorProject | null {
  if (value === null) return null
  if (!object(value) || String(value.canvasId) !== session.canvasId || String(value.nodeId) !== session.nodeId ||
    typeof (value.createdAt ?? value.createTime) !== 'string' || typeof (value.updatedAt ?? value.updateTime) !== 'string' || !isDocument(value.document) ||
    !Array.isArray(value.mediaRefs) || !value.mediaRefs.every(isMedia))
    throw new CollaborationError('INVALID_PROTOCOL', '剪辑工程响应无效，请重新打开')
  return { canvasId: session.canvasId, nodeId: session.nodeId, createdAt: String(value.createdAt
    ?? value.createTime), updatedAt: String(value.updatedAt ?? value.updateTime),
  document: value.document, mediaRefs: value.mediaRefs }
}

function parseAsset(value: unknown, fallbackType: number): VideoEditorAsset {
  if (!object(value)) throw fail()
  const url = text(value.url) || text(value.fileUrl) || text(value.coverUrl)
  const rawId = value.id ?? value.assetId
  const id = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId) : url
  if (!id || !url || !/^https?:\/\//i.test(url)) throw fail()
  const type = number(value.type) ?? fallbackType
  return {
    id, url, mediaType: mediaType(type),
    name: text(value.name) || text(value.title) || text(value.fileName),
    duration: number(value.duration), width: number(value.width), height: number(value.height),
    coverUrl: text(value.coverUrl) || text(value.cover), source: number(value.source), sourceType: text(value.sourceType),
  }
}

/** Bind all editor operations and asynchronous completions to the original node lease. */
export function createVideoEditorBridge(session: VideoEditorSession, active: () => boolean, hooks?: {
  initial?(project: VideoEditorProject | null): VideoEditorProject | null
  saving?(content: { document: VideoEditorDocument; mediaRefs: VideoEditorMedia[] }): number
  failed?(error: unknown): void
  saved?(project: VideoEditorProject, generation: number | undefined): void
  localProjectId?: string
  bootFailure?(failure: unknown): void
  canDiscardLocalProject?(): boolean
}): VideoEditorBridge & { localProjectId?: string; reportBootFailure(failure: unknown): void; canDiscardLocalProject(): boolean } {
  let progress: Progress | undefined
  let initialProject: Promise<VideoEditorProject | null> | undefined
  let readSucceeded = false
  let knownMedia = session.initialMedia
  const assertActive = () => {
    if (!active()) throw new CollaborationError('SESSION_CHANGED', '剪辑编辑器已关闭，请重新打开')
    session.assertActive()
  }
  const checked = async <T>(run: () => Promise<T>): Promise<T> => {
    assertActive()
    const result = await run()
    assertActive()
    return result
  }
  const scope = (value: { canvasId: string; nodeId: string }) => {
    if (value.canvasId !== session.canvasId || value.nodeId !== session.nodeId)
      throw new CollaborationError('INVALID_ARGUMENT', '剪辑工程不属于当前节点')
  }
  const getAssets = async (query: VideoEditorAssetQuery) => {
    if (!Number.isInteger(query.page) || query.page < 1 || !Number.isInteger(query.pageSize) || query.pageSize < 1 || query.pageSize > 100)
      throw new CollaborationError('INVALID_ARGUMENT', '素材分页参数无效')
    const types = query.mediaType === 'all' ? [1, 2, 3] : [query.mediaType === 'image' ? 1 : query.mediaType === 'audio' ? 3 : 2]
    const scopes = session.isOwner ? [undefined] : [undefined, session.canvasId]
    const sources = scopes.flatMap(canvasId => types.map(type => ({ type, canvasId })))
    const page = async (sourcePage: number, from: Source[], allowPartial: boolean) => {
      const results = await Promise.allSettled(from.map(async (source) => {
        const response = await request<AssetPage>('material-server/asset/aggregateQuery', {
          type: source.type, ...(source.canvasId && { canvasId: source.canvasId }), pageIndex: sourcePage,
          pageSize: query.pageSize, keyword: query.keyword || undefined, isPublic: 0, isDesc: 1,
        }, { silentError: true, headers: { 'x-canvas-actor': session.actorUserId } })
        if (response.code !== 'SUCCESS') throw new CollaborationError(String(response.code), response.msg || '素材库查询失败')
        const data = response.data ?? response.body
        if (!data || !Array.isArray(data.dataList)) throw fail()
        const total = number(data.total)
        if (total === undefined || total < 0) throw fail()
        return { list: data.dataList.map(item => parseAsset(item, source.type)), total, source }
      }))
      assertActive()
      const failures = results.filter(result => result.status === 'rejected').map(result => result.reason)
      const auth = failures.find(reason => object(reason) && (reason.name === 'AuthExpiredError' || reason.code === 'UNAUTHENTICATED'))
      if (auth) throw auth
      if (failures.length && (!allowPartial || failures.length === results.length)) throw failures[0]
      const pages = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
      return { items: pages.flatMap(result => result.list), total: pages.reduce((sum, item) => sum + item.total, 0),
        exhausted: pages.every(item => item.total <= sourcePage * query.pageSize), sources: pages.map(item => item.source) }
    }
    if (scopes.length === 1) {
      const result = await page(query.page, sources, false)
      return { list: result.items, total: result.total }
    }
    const filter = JSON.stringify([query.mediaType, query.keyword, query.pageSize])
    const current = query.page > 1 && progress?.filter === filter && progress.nextPage === query.page
      ? progress : { filter, nextPage: query.page, sourcePage: query.page - 1, seen: new Set<string>(), duplicates: 0, sources }
    progress = current
    const seen = new Set(current.seen)
    let { sourcePage, duplicates, sources: available } = current
    const list: VideoEditorAsset[] = []
    let total = 0, exhausted = false
    do {
      const result = await page(++sourcePage, available, sourcePage === 1)
      total = result.total; exhausted = result.exhausted; available = result.sources
      for (const item of result.items) {
        if (seen.has(item.id)) duplicates++
        else { seen.add(item.id); list.push(item) }
      }
    } while (!list.length && !exhausted)
    if (progress === current) progress = { filter, nextPage: query.page + 1, sourcePage, seen, duplicates, sources: available }
    return { list, total: exhausted ? seen.size : Math.max(seen.size + 1, total - duplicates) }
  }
  return {
    localProjectId: hooks?.localProjectId,
    reportBootFailure: failure => hooks?.bootFailure?.(failure),
    canDiscardLocalProject: () => hooks?.canDiscardLocalProject?.() ?? false,
    getProject: (params) => {
      scope(params)
      return checked(async () => {
        initialProject ??= session.getProject().then(value => parseProject(value, session))
        const project = await initialProject
        assertActive()
        const effective = hooks?.initial?.(project) ?? project
        knownMedia = [...(effective?.mediaRefs ?? []), ...session.initialMedia]
        const references = new Map<string, string>()
        for (const item of knownMedia) {
          if (references.has(item.id) && references.get(item.id) !== item.url)
            throw new CollaborationError('VERSION_CONFLICT', '剪辑素材地址已变化，请在基线画布核对')
          references.set(item.id, item.url)
        }
        readSucceeded = true
        return effective
      })
    },
    saveProject: (params) => {
      scope(params)
      return checked(async () => {
        if (!readSucceeded) throw new CollaborationError('EDITOR_PROJECT_UNAVAILABLE', '剪辑工程未能读取，无法保存，请重新打开')
        if (!isDocument(params.document)) throw new CollaborationError('EDITOR_PROJECT_UNAVAILABLE', '剪辑工程格式无法安全保存，请在基线画布核对')
        const merged = new Map(retainedMedia(hooks?.localProjectId, params.document, knownMedia).map(item => [item.id, item]))
        for (const item of params.mediaRefs) {
          if (merged.has(item.id) && merged.get(item.id)?.url !== item.url)
            throw new CollaborationError('VERSION_CONFLICT', '剪辑素材地址已变化，请在基线画布核对')
          merged.set(item.id, item)
        }
        const content = { document: params.document, mediaRefs: [...merged.values()] }
        const generation = hooks?.saving?.(content)
        const project = parseProject(await session.saveProject(content), session)
        if (!project) throw new CollaborationError('INVALID_PROTOCOL', '剪辑工程保存结果无效')
        knownMedia = project.mediaRefs
        hooks?.saved?.(project, generation)
        return project
      }).catch((error) => { hooks?.failed?.(error); throw error })
    },
    listAssets: query => checked(() => getAssets(query)),
    uploadExport: (blob, meta) => checked(async () => {
      const file = new File([blob], meta.filename || `export-${Date.now()}.${meta.mediaType === 'audio' ? 'mp3' : 'mp4'}`, {
        type: blob.type || (meta.mediaType === 'audio' ? 'audio/mpeg' : 'video/mp4'),
      })
      const url = await session.upload(file)
      if (!/^https?:\/\//i.test(url)) throw new CollaborationError('INVALID_PROTOCOL', '剪辑导出上传失败')
      assertActive()
      await session.attachExport({ url, mediaType: meta.mediaType })
      assertActive()
      return { url }
    }),
  }
}
