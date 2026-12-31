/** Client state for the account's analytics preference. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'

type Result = { ok: true; value: boolean | null } | { ok: false }

/** Preference state displayed by the settings row. */
export interface PreferenceState {
  status: 'loading' | 'ready' | 'error'
  enabled: boolean
  busy: boolean
  saveFailed: boolean
}

/** Reads and writes the accepted preference through the authenticated Host. */
export class AnalyticsPreference {
  /** Observable preference state. */
  readonly state = createSnapshotStore<PreferenceState>({ status: 'loading', enabled: false, busy: false, saveFailed: false })
  private revision = 0
  private disposed = false

  /**
   * @param read - read the persisted preference.
   * @param write - save the requested preference.
   */
  constructor(private readonly read: () => Promise<Result>, private readonly write: (value: boolean) => Promise<Result>) {}

  /** Read the preference again, ignoring stale replies after a write or disposal. */
  async refresh(): Promise<void> {
    if (this.disposed || this.state.getSnapshot().busy) return
    const revision = ++this.revision
    try {
      const result = await this.read()
      if (revision !== this.revision) return
      if (!result.ok || result.value === null) {
        this.state.update((state) => { state.status = 'error' })
        return
      }
      const value = result.value
      this.state.update((state) => { state.enabled = value; state.status = 'ready'; state.saveFailed = false })
    } catch (_error) {
      if (revision !== this.revision) return
      this.state.update((state) => { state.status = 'error' })
    }
  }

  /** Save a requested value without publishing it before the Host accepts it.
   * @param enabled - requested value.
   */
  async setEnabled(enabled: boolean): Promise<void> {
    if (this.disposed || this.state.getSnapshot().busy || this.state.getSnapshot().status !== 'ready') return
    const revision = ++this.revision
    this.state.update((state) => { state.busy = true; state.saveFailed = false })
    try {
      const result = await this.write(enabled)
      if (revision !== this.revision) return
      if (!result.ok || result.value === null) {
        this.state.update((state) => { state.busy = false; state.saveFailed = true; state.status = 'error' })
        return
      }
      const value = result.value
      this.state.update((state) => { state.enabled = value; state.busy = false })
    } catch (_error) {
      if (revision !== this.revision) return
      this.state.update((state) => { state.busy = false; state.saveFailed = true; state.status = 'error' })
    }
  }

  /** Stop editing until the policy connection is restored. */
  unavailable(): void {
    if (this.disposed) return
    this.revision++
    this.state.update((state) => { state.status = 'error'; state.busy = false })
  }

  /** Prevent pending replies from publishing after plugin disposal. */
  dispose(): void { this.disposed = true; this.revision++ }
}
