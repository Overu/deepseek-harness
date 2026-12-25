import type { DirectorDocument, DirectorDeskExport } from '@insight/director-desk'
import type { DirectorDeskMediaKind } from './media'

/** Serialized director editor document and animation curves. */
export type DirectorDeskProject = { document: DirectorDocument; curves: unknown }
export type { DirectorDeskExport }
export type DirectorDeskPreparedExport = { file: File; kind: DirectorDeskMediaKind }

/** One editor instance owns a node lease until its window closes. */
export interface DirectorDeskSession {
  exportRecovery?: { readonly pending: boolean; discard(): Promise<void> }
  recordActivity(): void
  canvasId: string
  nodeId: string
  initialProject?: DirectorDeskProject
  assertActive(): void
  saveProject(project: DirectorDeskProject): Promise<void>
  export(result: DirectorDeskPreparedExport, project: DirectorDeskProject): Promise<void>
}

export type DirectorDeskModule = Pick<typeof import('@insight/director-desk'), 'DirectorDesk' | 'makeEmptyDraft'>
