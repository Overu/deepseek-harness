import { isDocument, isMedia } from './bridge'
import type { VideoEditorDocument, VideoEditorMedia, VideoEditorProject, VideoEditorSession } from './session'

type Content = { document: VideoEditorDocument; mediaRefs: VideoEditorMedia[] }
type Draft = Content & { version: 1; base: string; owner: string; generation: number }
export type VideoDraftEntry = { key: string; draft: Draft; matches: boolean }
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item)
const fingerprint = (project: VideoEditorProject | null) => canonical(project)
function contentFingerprint({ document: timeline, mediaRefs }: Content) {
  const value: unknown = JSON.parse(JSON.stringify({ document: timeline, mediaRefs }))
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
      // The editor assigns a fresh local project ID each time it opens the same cloud timeline.
      if ('id' in serialized.metadata) delete serialized.metadata.id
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
  let cloudContent: string | undefined
  let localContent: string | undefined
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
  const persist = (content: Content, signature: string) => {
    if (!base || !isDocument(content.document) || !content.mediaRefs.every(isMedia))
      throw new Error('剪辑草稿无法安全保存')
    const next = generation + 1
    const nextKey = prefix + owner + ':' + next
    storage.setItem(nextKey, JSON.stringify({ version: 1, base, owner, generation: next, ...content } satisfies Draft))
    const previous = currentKey
    generation = next
    currentKey = nextKey
    localContent = signature
    if (previous) storage.removeItem(previous)
  }
  const write = (content: Content) => {
    const signature = contentFingerprint(content)
    // Reverting to the old cloud state while a different edit is saving is itself an edit.
    if (currentKey && storage.getItem(currentKey) !== null) {
      if (signature === localContent) return
    } else if (!selected && signature === cloudContent) return
    persist(content, signature)
  }
  return {
    prepare(project: VideoEditorProject | null) {
      base = fingerprint(project)
      cloudContent = project ? contentFingerprint(project) : undefined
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
      // Another window may still own a matching record. Leave its generation intact.
      return [...latest.values()].filter(entry => contentFingerprint(entry.draft) !== cloudContent)
    },
    select(entry: VideoDraftEntry) {
      const current = read(entry.key)
      if (!current || canonical(current) !== canonical(entry.draft)) throw new Error('本地剪辑草稿已变化，请重新打开核对')
      selected = entry
    },
    write,
    saving(content: Content) {
      // The editor serializes asynchronously. Its payload may predate the latest observed timeline.
      if (!currentKey || storage.getItem(currentKey) === null) write(content)
      return generation
    },
    generation: () => generation,
    saved(project: VideoEditorProject, before: number | undefined) {
      const next = fingerprint(project)
      const own = currentKey ? read(currentKey) : null
      const draft = own ?? selected?.draft
      cloudContent = contentFingerprint(project)
      const observed = draft && contentFingerprint(draft)
      const confirmed = before !== undefined && observed === cloudContent
      base = next
      if (confirmed) {
        if (currentKey && own) remove({ key: currentKey, draft: own, matches: true })
        currentKey = undefined
        localContent = undefined
        if (selected) remove(selected)
        selected = undefined
      } else if (own && observed) {
        persist({ document: own.document, mediaRefs: own.mediaRefs }, observed)
      }
    },
    discard(entry: VideoDraftEntry) { remove(entry) },
    hasPending() {
      return !!(currentKey && read(currentKey)) || !!(selected && read(selected.key))
    },
    close() {},
  }
}
