import type { NativeParameterEdit } from './nativeParameters'
import type { GroupRuns } from './groupRuns'
import type { GraphAction } from './graphActions'
import type { CanvasPeopleSnapshot } from './people'
import type { MemberQuota } from './members'
import type { HistoryDirection } from './nativeHistory'
import type { RunQuote } from './runs'
import type { FormalAction } from './seedanceFormal'
import type { CopyRecord } from './copies'

/** A task tracked by the resident canvas for the current actor. */
export interface RunDisplay {
  nodeIds: string[]
  groupId?: string
  phase: 'pending' | 'accepted' | 'running' | 'settling' | 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'unknown'
  taskId?: string
  message?: string
}

/** Confirmed local user commands can be undone after their result is known. */
export interface CollaborationHistory {
  available(direction: HistoryDirection): boolean
  apply(direction: HistoryDirection): Promise<void>
}

export interface NodeOccupant {
  userId: string
  displayName?: string
  owned: boolean
}

/** A gesture can end before the server grants its lease. */
export interface GraphGesture {
  ready: Promise<void>
  finish(action: GraphAction): Promise<string[]>
  cancel(): void
}

/** A parameter panel is valid only under its original view, version and lock grant. */
export interface NodeEdit {
  readonly version: string
  /** True while the original view, grant, session and version still allow this edit. */
  isCurrent(): boolean
  recordActivity(): void
  save(action: Extract<GraphAction, { type: 'configure' | 'configureTool' | 'createInputs' | 'reorderInputs' | 'selectResult' | 'gridCrop' }>): Promise<string[]>
}

export interface CollaborationGraph {
  edit(id: string): NodeEdit
  /** Capture the active grant without exposing the lock token to controls. */
  parameterGuard?(id: string): () => boolean
  /** Queue an input on the current grant. Only its own receipts can advance its version. */
  changeParameter?(id: string, edit: NativeParameterEdit): void
  discardParameters?(draft: string): void
  flushParameters?(id?: string): Promise<void>
  version(): string
  begin(ids: string[]): GraphGesture
  /** Return the IDs created by the confirmed command, in operation order. */
  apply(action: GraphAction, expectedVersion?: string): Promise<string[]>
}

/** Only confirmed graph data is visible to the host Agent. */
export interface CollaborationViewState {
  status: 'connecting' | 'ready' | 'offline' | 'error'
  connected: boolean
  synchronized: boolean
  actorUserId: string
  isOwner: boolean
  /** Whether the server currently has collaborators for this canvas. */
  collaborationActive?: boolean
  people: CanvasPeopleSnapshot
  occupancy: ReadonlyMap<string, NodeOccupant>
  takeoverAvailable?: boolean
  takeoverEpoch?: string
  backupPermitted?: boolean
  backupAvailable?: boolean
  leaveUncertain?: boolean
  canEdit: boolean
  canExecute?: boolean
  runs?: readonly RunDisplay[]
  /** The owner of an in-flight text save can keep typing into the next draft. */
  canDraft: boolean
  hasDraft: boolean
  pendingTools?: ReadonlySet<string>
  nativePending?: string
  parameterError?: string
  parameterDraft?: string
  conflict: boolean
  selectedId?: string
  draft?: string
  message?: string
  saving: boolean
  locked: boolean
}
export interface CollaborationView {
  readonly backup?: {
    current(): CopyRecord | null
    prepare(name: string): CopyRecord
    resolve(record: CopyRecord, retry?: boolean, submitIfAbsent?: boolean): Promise<CopyRecord>
    dismiss(record: CopyRecord): void
  }
  leave?(): Promise<void>
  resolveLeave?(): Promise<void>
  readonly editors?: import('./specialty').SpecialistEditors
  readonly graph?: CollaborationGraph
  readonly groupRuns?: GroupRuns & { readonly canvasId: string }
  readonly history?: CollaborationHistory
  readonly generation?: {
    quoteFormal(action: FormalAction): Promise<RunQuote>
    submitFormal(action: FormalAction, quote: RunQuote): Promise<void>
    /** Read the confirmed node price without granting permission to submit it. */
    estimate(id: string): Promise<RunQuote>
    quote(ids: string[], options?: { strategy: 'total'; groupId?: string }): Promise<RunQuote>
    submit(ids: string[], quote: RunQuote): Promise<void>
    refresh(): Promise<void>
  }
  getState(): CollaborationViewState
  subscribe(listener: () => void): () => void
  select(nodeId: string): Promise<void>
  /** Check that a batch upload still belongs to its original editing session and view. */
  prepareImport?(version: string): Promise<() => boolean>
  /** Resolve a library or uploaded file against the original node lease and revision. */
  material?(nodeId: string, resolveUrl: (active: () => boolean) => Promise<string>): Promise<void>
  change(nodeId: string, value: string): void
  save(nodeId: string, value: string): Promise<void>
  discard(nodeId: string): void
  release(nodeId: string): Promise<void>
  share?(thumbnailUrl: string): Promise<string>
  rename?(previous: string, name: string): Promise<void>
  takeOver?(): Promise<void>
  retry(): Promise<void>
  quota(): Promise<MemberQuota>
}
