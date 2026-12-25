import type { ComponentType } from 'react'
import type { EditorAssetListItem, EditorAssetListParams, EditorClip, EditorDocument, EditorHostBridge, EditorMediaType,
  EditorProject, MediaRef, OpenVideoEditorOptions } from '@insight/video-editor'

export type VideoEditorMediaType = EditorMediaType
export type VideoEditorMedia = MediaRef
export type VideoEditorAsset = EditorAssetListItem
export type VideoEditorAssetQuery = EditorAssetListParams
export type VideoEditorClip = EditorClip
export type VideoEditorDocument = EditorDocument
export type VideoEditorProject = EditorProject
export type VideoEditorBridge = EditorHostBridge
export type VideoEditorModalProps = OpenVideoEditorOptions
export type VideoEditorExport = { url: string; mediaType: 'video' | 'audio' }

/** An editor is bound to a single session and node lease until it closes. */
export interface VideoEditorSession {
  exportRecovery?: { readonly pending: boolean; discard(): Promise<void> }
  canvasId: string
  nodeId: string
  actorUserId: string
  environment: string
  isOwner: boolean
  initialMedia: VideoEditorMedia[]
  assertActive(): void
  recordActivity(): void
  subscribe(listener: () => void): () => void
  getProject(): Promise<unknown>
  saveProject(input: { document: VideoEditorDocument; mediaRefs: VideoEditorMedia[] }): Promise<unknown>
  upload(file: File): Promise<string>
  attachExport(result: VideoEditorExport): Promise<void>
}

export interface VideoEditorModule {
  VideoEditorModal: ComponentType<OpenVideoEditorOptions>
  observeDraft?(localProjectId: string, originalMedia: VideoEditorMedia[],
    onChange: (value: { document: VideoEditorDocument; mediaRefs: VideoEditorMedia[] }) => void,
    onError: (error: unknown) => void): { arm(): void; capture(): void; dispose(): void }
}
