import type { VideoEditorModule } from './session'

/** Load the baseline editor only when the user opens a video editing node. */
export async function loadVideoEditor(): Promise<VideoEditorModule> {
  const [module, draft] = await Promise.all([import('@insight/video-editor'), import('./observe')])
  return { ...module, observeDraft: draft.observeVideoDraft }
}
