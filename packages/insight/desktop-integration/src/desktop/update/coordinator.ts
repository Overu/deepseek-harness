/** Insight source admission, exact-asset confirmation, and serialized native update actions. */
import {
  assertInsightUpdateMetadata, insightUpdateAssetIdentity, matchesInsightUpdateAsset, InsightUpdateError,
  type InsightUpdateAssetMetadata, type InsightUpdateCandidate,
} from './candidate.ts'

/** Native state fields used to admit and authorize product update actions. */
export interface InsightUpdateCoordinatorState {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'error'
  readonly version?: string
}

/** Product dismissal state; native-specific diagnostic fields remain on native states. */
export interface InsightIdleUpdateState {
  readonly phase: 'idle'
}

/** Trusted source identity selected by the product controller. */
export interface InsightUpdateFeedIdentity {
  readonly id: string
  readonly allowPrerelease: boolean
}

/** Operations owned by one native coordinator and its event listeners. */
export interface InsightUpdateNative<State extends InsightUpdateCoordinatorState> {
  /**
   * Check the selected source, reporting metadata before publishing availability.
   * @returns The checked native state.
   */
  check(): Promise<State>
  /**
   * Download the exact approved target.
   * @param version - Exact approved target.
   * @returns Download result.
   */
  download(version: string): Promise<State>
  /**
   * Install the exact approved target through the native shutdown guard.
   * @param version - Exact approved target.
   * @returns Installation handoff result.
   */
  install(version: string): Promise<State>
  /** Detach listeners while retaining any listeners needed for pending native work to settle. */
  dispose(): void
}

/** Native notifications scoped to one source check. */
export interface InsightUpdateNativeEvents<State extends InsightUpdateCoordinatorState> {
  /**
   * Publish a native state to the product owner.
   * @param state - State emitted by this native coordinator.
   */
  publish(state: State): void
  /**
   * Validate check metadata before returning it to the native coordinator; invalid metadata throws.
   * @param info - Checked metadata, or undefined when the updater returned no result.
   */
  checked(info: InsightUpdateAssetMetadata | undefined): void
  /**
   * Authorize a completion event against the selected candidate.
   * @param info - Download completion metadata.
   * @returns Whether it matches the selected candidate exactly.
   */
  acceptsDownloaded(info: InsightUpdateAssetMetadata): boolean
}

/** Process-owned native adapter; it creates one disposable coordinator per checked source. */
export interface InsightUpdateDriver<Feed extends InsightUpdateFeedIdentity, State extends InsightUpdateCoordinatorState> {
  /**
   * Create the native owner and its scoped event adapter.
   * @param feed - Trusted source to configure atomically with its native check.
   * @param events - Notifications retained only for the created coordinator's native lifetime.
   * @returns Native check, download, installation and listener ownership.
   */
  create(feed: Feed, events: InsightUpdateNativeEvents<State>): InsightUpdateNative<State>
}

interface CheckOperation<State extends InsightUpdateCoordinatorState> {
  readonly feedId: string
  readonly promise: Promise<State | InsightIdleUpdateState>
}

/** Owns Insight's source selection while the native coordinator owns download and installation. */
export class InsightUpdateCoordinator<Feed extends InsightUpdateFeedIdentity, State extends InsightUpdateCoordinatorState> {
  private current: State | InsightIdleUpdateState = { phase: 'idle' }
  private native: InsightUpdateNative<State> | undefined
  private candidate: InsightUpdateCandidate | undefined
  private checkOperation: CheckOperation<State> | undefined
  private actionOperation: { readonly kind: 'download' | 'install'; readonly promise: Promise<State | InsightIdleUpdateState> } | undefined
  private generation = 0
  private disposed = false

  /**
   * @param publish - Receives live native states and product dismissals until disposal.
   * @param driver - Creates a native coordinator for each checked source; it owns native resources.
   */
  constructor(
    private readonly publish: (state: State | InsightIdleUpdateState) => void,
    private readonly driver: InsightUpdateDriver<Feed, State>,
  ) {}

  /**
   * Latest state published by the active native coordinator.
   * @returns Current native state or the product dismissal state.
   */
  get state(): State | InsightIdleUpdateState { return this.current }

  /**
   * Target revision captured by native confirmation dialogs.
   * @returns Monotonic target selection revision.
   */
  get revision(): number { return this.generation }

  /**
   * Serialize signed source selection with its native metadata check.
   * @param manual - Whether discovery failures must be published and a different active source queued.
   * @param feed - Trusted Insight source, already selected by the product controller.
   * @returns The selected release or discovery failure.
   */
  async check(manual: boolean, feed: Feed): Promise<State | InsightIdleUpdateState> {
    this.assertLive()
    if (this.actionOperation !== undefined || this.candidate !== undefined) return this.current
    const active = this.checkOperation
    if (active !== undefined && (!manual || active.feedId === feed.id)) {
      const state = await active.promise
      if (manual && state.phase === 'error') this.setState(state)
      return state
    }
    const operation: CheckOperation<State> = {
      feedId: feed.id,
      promise: Promise.resolve(active?.promise).then(() => this.doCheck(feed))
        .finally(() => { if (this.checkOperation === operation) this.checkOperation = undefined }),
    }
    this.checkOperation = operation
    const state = await operation.promise
    if (manual && state.phase === 'error') this.setState(state)
    return state
  }

  /**
   * Forget an unconsumed target so another source can be checked.
   * @param expectedVersion - Version displayed in the product's skip action.
   * @returns The published idle state.
   */
  dismissAvailable(expectedVersion: string): State | InsightIdleUpdateState {
    this.assertLive()
    if (this.checkOperation !== undefined) throw new InsightUpdateError('INSIGHT_UPDATE_BUSY', 'desktop update: cannot dismiss an update while checking')
    if (this.actionOperation !== undefined || this.current.phase !== 'available') {
      throw new InsightUpdateError('INSIGHT_UPDATE_BUSY', 'desktop update: cannot dismiss a download or prepared update')
    }
    if (this.candidate?.version !== expectedVersion) throw new InsightUpdateError('INSIGHT_UPDATE_STALE', 'desktop update: available update does not match the dismissal')
    this.retire()
    return this.setState({ phase: 'idle' })
  }

  /**
   * Download the exact source and asset whose version the user confirmed.
   * @param version - Version displayed in the confirmation.
   * @param revision - Target revision captured when confirmation began.
   * @returns Prepared update state or a download failure.
   */
  async download(version: string, revision = this.generation): Promise<State | InsightIdleUpdateState> {
    this.assertLive()
    if (revision !== this.generation) return this.current
    if (this.actionOperation?.kind === 'install') return this.current
    if (this.actionOperation !== undefined) return this.actionOperation.promise
    const approved = this.candidate
    const approvedAvailable = this.current.phase === 'available'
    const operation = Promise.resolve().then(async () => {
      await this.checkOperation?.promise
      this.assertLive()
      const selected = this.candidate
      if (selected === undefined || this.native === undefined) throw new InsightUpdateError('INSIGHT_UPDATE_UNAVAILABLE', 'desktop update: no checked update is available')
      if (version !== selected.version || (approvedAvailable && (approved === undefined ||
        approved.feedId !== selected.feedId || approved.assetIdentity !== selected.assetIdentity))) {
        throw new InsightUpdateError('INSIGHT_UPDATE_STALE', 'desktop update: download confirmation is stale')
      }
      return this.native.download(version)
    }).finally(() => { if (this.actionOperation?.promise === operation) this.actionOperation = undefined })
    this.actionOperation = { kind: 'download', promise: operation }
    return operation
  }

  /**
   * Delegate a separately confirmed installation to the native shutdown guard.
   * @param version - Version displayed in the confirmation.
   * @param revision - Target revision captured when confirmation began.
   * @returns Installation handoff or preparation failure.
   */
  async install(version: string, revision = this.generation): Promise<State | InsightIdleUpdateState> {
    this.assertLive()
    if (revision !== this.generation) return this.current
    if (this.candidate?.version !== version) throw new InsightUpdateError('INSIGHT_UPDATE_NOT_READY', 'desktop update: confirmed target is not ready')
    if (this.actionOperation?.kind === 'install') return this.actionOperation.promise
    if (this.native === undefined || this.actionOperation !== undefined) throw new InsightUpdateError('INSIGHT_UPDATE_NOT_READY', 'desktop update: confirmed target is not ready')
    const operation = this.native.install(version)
      .finally(() => { if (this.actionOperation?.promise === operation) this.actionOperation = undefined })
    this.actionOperation = { kind: 'install', promise: operation }
    return operation
  }

  /** Stop source discovery and detach native update listeners. */
  dispose(): void {
    this.disposed = true
    this.native?.dispose()
  }

  private assertLive(): void {
    if (this.disposed) throw new InsightUpdateError('INSIGHT_UPDATE_DISPOSED', 'Insight updates are disposed')
  }

  private setState(state: State | InsightIdleUpdateState): State | InsightIdleUpdateState {
    if (!this.disposed) {
      this.current = state
      this.publish(state)
    }
    return state
  }

  private retire(): void {
    this.native?.dispose()
    this.native = undefined
    this.candidate = undefined
    this.generation++
  }

  private async doCheck(feed: Feed): Promise<State | InsightIdleUpdateState> {
    if (this.disposed) return this.current
    this.retire()
    let checked: InsightUpdateAssetMetadata | undefined
    const native = this.driver.create(feed, {
      publish: (state) => { this.setState(state) },
      checked: (info) => {
        checked = info
        if (info !== undefined) assertInsightUpdateMetadata(info, feed.allowPrerelease)
      },
      acceptsDownloaded: info => this.candidate !== undefined && matchesInsightUpdateAsset(info, this.candidate.assetIdentity),
    })
    this.native = native
    const state = await native.check()
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- dispose() may run while native.check() is pending.
    if (this.disposed) return this.current
    if (state.phase === 'available' && checked !== undefined) {
      this.candidate = { version: checked.version, feedId: feed.id, assetIdentity: insightUpdateAssetIdentity(checked) }
    }
    return state
  }
}
