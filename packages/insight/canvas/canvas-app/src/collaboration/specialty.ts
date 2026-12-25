import type { DirectorDeskSession } from './directorDesk/types'
import type { VideoEditorSession } from './videoEditor/session'
import type { VideoProcessSession } from './videoProcess/VideoProcessControl'
import type { CanvasSnapshot, EditOperation, SessionIdentity } from './protocol'
import type { ModelCatalog } from './nativeMedia'

/** Editors receive node-scoped operations. Session proofs stay inside the resident service. */
export interface SpecialistEditors {
  prepareLayer(id: string, source: string, file: File): Promise<string>
  refreshTasks(): Promise<void>
  draftScope(id: string): { environment: string; actorUserId: string; canvasId: string; inputKey: string }
  storyboard(id: string, selection: { rows: number[]; params: import('./protocol').JsonObject }): Promise<import('./nativeToolRun').NativeToolSession>
  nativeTool(id: string, request?: import('./nativeToolRun').NativeToolRequest): Promise<import('./nativeToolRun').NativeToolSession>
  videoExport(id: string): Promise<ReturnType<typeof import('./videoClipRecovery').createVideoClipExport>>
  imageExport(id: string): Promise<ReturnType<typeof import('./localToolExport').createLocalToolExport>>
  storyboardExport(id: string): Promise<ReturnType<typeof import('./localToolExport').createLocalToolExport>>
  videoProcess(id: string): Promise<VideoProcessSession>
  videoEditor(id: string): Promise<VideoEditorSession>
  directorDesk(id: string): Promise<DirectorDeskSession>
}

export interface ToolLease {
  id: string
  environment: string
  recordActivity(): void
  session: SessionIdentity
  project: {
    read(): Promise<unknown>
    write(document: unknown, mediaRefs: unknown[]): Promise<unknown>
  }
  snapshot(): CanvasSnapshot
  catalog(): ModelCatalog
  assertActive(): void
  assertExport(): void
  subscribe(listener: () => void): () => void
  commit(operations: EditOperation[]): Promise<void>
  execute<T>(ids: string[], check: () => void, action: (verify: () => void) => Promise<T>): Promise<T>
  reportError(error: unknown): void
}
