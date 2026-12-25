import { isDocument, isMedia } from './bridge'
import type { VideoEditorDocument, VideoEditorMedia, VideoEditorProject, VideoEditorSession } from './session'

type Content = { document: VideoEditorDocument; mediaRefs: VideoEditorMedia[] }
type Draft = Content & { version: 1; base: string; owner: string; generation: number }
export type VideoDraftEntry = { key: string; draft: Draft; matches: boolean }
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item)
const fingerprint = (project: VideoEditorProject | null) => canonical(project)
function contentFingerprint(content: Content) {
  const value: unknown = JSON.parse(JSON.stringify(content))
  if (!value || typeof value !== 'object' || !('document' in value) || !value.document || typeof value.document !== 'object')
    return canonical(value)
  const document = value.document
  if ('metadata' in document && document.metadata && typeof document.metadata === 'object' && 'durationMs' in document.metadata)
    delete document.metadata.durationMs
  const removeTime = (scene: unknown) => {
    if (scene && typeof scene === 'object' && 'updatedAt' in scene) delete scene.updatedAt
  }
  if ('scenes' in document && Array.isArray(document.scenes)) document.scenes.forEach(removeTime)
  if ('opencutSerialized' in document && document.opencutSerialized && typeof document.opencutSerialized === 'object') {
    const serialized = document.opencutSerialized
    if ('metadata' in serialized && serialized.metadata && typeof serialized.metadata === 'object') {
      if ('updatedAt' in serialized.metadata) delete serialized.metadata.updatedAt
      if ('duration' in serialized.metadata) delete serialized.metadata.duration
    }
    if ('scenes' in serialized && Array.isArray(serialized.scenes)) serialized.scenes.forEach(removeTime)
  }
  return canonical(value)
}

/** Store each editor's unsent timeline under a separate immutable local-storage record. */
export function createVideoDraft(session: VideoEditorSession, storage: Storage) {
  const prefix = 'dsh:video-editor-draft:v2:' + JSON.stringify([
    session.environment, session.actorUserId, session.canvasId, session.nodeId,
  ]) + ':'
  const owner = crypto.randomUUID()
  let base = ''
  let generation = 0
  let currentKey: string | undefined
  let selected: VideoDraftEntry | undefined
  const read = (key: string): Draft | null => {
    const raw = storage.getItem(key)
    if (!raw) return null
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1 ||
        !('base' in value) || typeof value.base !== 'string' || !('owner' in value) || typeof value.owner !== 'string' ||
        !('generation' in value) || !Number.isSafeInteger(value.generation) || Number(value.generation) < 1 ||
        !('document' in value) || !isDocument(value.document) ||
        !('mediaRefs' in value) || !Array.isArray(value.mediaRefs) || !value.mediaRefs.every(isMedia))
      throw new Error('本地剪辑草稿无法读取，请保留本地数据并联系支持')
    const draft = value as Draft
    if (key !== prefix + draft.owner + ':' + draft.generation) throw new Error('本地剪辑草稿编号无效')
    return draft
  }
  const remove = (entry: VideoDraftEntry) => {
    const existing = read(entry.key)
    if (existing && canonical(existing) === canonical(entry.draft)) storage.removeItem(entry.key)
  }
  const write = (content: Content) => {
    if (!base || !isDocument(content.document) || !content.mediaRefs.every(isMedia))
      throw new Error('剪辑草稿无法安全保存')
    const next = generation + 1
    const nextKey = prefix + owner + ':' + next
    storage.setItem(nextKey, JSON.stringify({ version: 1, base, owner, generation: next, ...content } satisfies Draft))
    const previous = currentKey
    generation = next
    currentKey = nextKey
    if (previous) storage.removeItem(previous)
  }
  return {
    prepare(project: VideoEditorProject | null) {
      base = fingerprint(project)
      const latest = new Map<string, VideoDraftEntry>()
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index)
        if (!key?.startsWith(prefix)) continue
        const draft = read(key)
        if (!draft) continue
        const previous = latest.get(draft.owner)
        if (!previous || draft.generation > previous.draft.generation)
          latest.set(draft.owner, { key, draft, matches: draft.base === base })
      }
      return [...latest.values()]
    },
    select(entry: VideoDraftEntry) {
      const current = read(entry.key)
      if (!current || canonical(current) !== canonical(entry.draft)) throw new Error('本地剪辑草稿已变化，请重新打开核对')
      selected = entry
    },
    write,
    generation: () => generation,
    saved(project: VideoEditorProject, before: number | undefined) {
      const next = fingerprint(project)
      const own = currentKey ? read(currentKey) : null
      const draft = own ?? selected?.draft
      const confirmed = !!draft && before === generation &&
        contentFingerprint({ document: draft.document, mediaRefs: draft.mediaRefs }) ===
          contentFingerprint({ document: project.document, mediaRefs: project.mediaRefs })
      base = next
      if (confirmed) {
        if (currentKey && own) remove({ key: currentKey, draft: own, matches: true })
        currentKey = undefined
        if (selected) remove(selected)
        selected = undefined
      } else if (own) write({ document: own.document, mediaRefs: own.mediaRefs })
    },
    discard(entry: VideoDraftEntry) { remove(entry) },
    hasPending() {
      return !!(currentKey && read(currentKey)) || !!(selected && read(selected.key))
    },
    close() {},
  }
}
