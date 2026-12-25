import type { VideoEditorDocument, VideoEditorMedia } from './session'

const removals = new Map<string, Set<string>>()

/** Keep explicit library edits scoped to one local project instance. */
export function observeMediaRemovals(project: string) {
  const removed = new Set<string>()
  removals.set(project, removed)
  return () => { if (removals.get(project) === removed) removals.delete(project) }
}

/** Baseline add, remove and undo commands report each affected asset. */
export function recordMediaRemoval(project: string, id: string, removed: boolean) {
  const ids = removals.get(project)
  if (removed) ids?.add(id)
  else ids?.delete(id)
}

/** Preserve unavailable assets and references from other scenes even after deleting a library item. */
export function retainedMedia(project: string | undefined, document: VideoEditorDocument, media: VideoEditorMedia[]) {
  const removed = project && removals.get(project)
  if (!removed || !removed.size) return media
  const used = new Set<string>()
  function visit(item: unknown) {
    if (!item || typeof item !== 'object') return
    if ('mediaId' in item && typeof item.mediaId === 'string') used.add(item.mediaId)
    for (const child of Object.values(item)) visit(child)
  }
  visit(document.scenes)
  visit(document.opencutSerialized)
  visit(document.clips)
  return media.filter(item => !removed.has(item.id) || used.has(item.id))
}
