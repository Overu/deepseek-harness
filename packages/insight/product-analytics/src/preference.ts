/** The account Host owns the preference. Main rechecks its revision before every admission and export. */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, statSync, renameSync, unlinkSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { z } from 'zod'
import type { InsightDeliveryPolicy } from './delivery.ts'
import type { InsightTelemetryAccountContext } from './telemetry-types.ts'

const filename = 'insight-analytics-preference.json'
const preference = z.strictObject({
  version: z.literal(1),
  enabled: z.boolean(),
  revision: z.uuid(),
  mainPid: z.number().int().positive().nullable(),
})

function read(home: string): z.infer<typeof preference> | undefined {
  try {
    return preference.parse(JSON.parse(readFileSync(join(home, filename), 'utf8')))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

/** Read the saved choice before activating either sender. Only a first use defaults to enabled.
 * @param home - account-specific DSH_HOME.
 * @returns the saved choice or the initial default.
 */
export function readPreference(home: string): boolean {
  return read(home)?.enabled ?? true
}

/** Atomically commit the preference and the current Desktop parent's permission to send.
 * @param home - account-specific DSH_HOME.
 * @param enabled - user choice, independent of deployment availability.
 * @param available - whether the Host deployment allows this sender.
 */
export function writePreference(home: string, enabled: boolean, available: boolean): void {
  const revision = randomUUID()
  const temporary = join(home, `.${filename}.${revision}`)
  const value = { version: 1, enabled, revision, mainPid: enabled && available ? process.ppid : null }
  try {
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx', flush: true })
    renameSync(temporary, join(home, filename))
  } catch (error) {
    try { unlinkSync(temporary) } catch (_cleanupError) { /* A failed exclusive create may leave no temporary file. */ }
    throw error
  }
}

// There is one Main observer per Desktop instance. The marker is held from before the second
// permission check until Main has cancelled the last request and discarded the queue.
function marker(home: string, pid: number): string {
  return join(home, `.${filename}.${pid}.active`)
}

function released(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false }) === undefined
}

// A crash may leave a marker belonging to an earlier process with the same PID.
function clearStaleMarker(home: string): void {
  const path = marker(home, process.pid)
  if (released(path)) return
  const started = Number(readFileSync(path, 'utf8'))
  if (Number.isFinite(started) && started > 0 && started < performance.timeOrigin) unlinkSync(path)
}

/** Wait for Main to drop its previous permission after the Host commits an opt-out.
 * @param home - account-specific DSH_HOME.
 * @param signal - Host lifetime and confirmation deadline.
 * @returns whether Main has acknowledged, or never acquired, a permission.
 */
export async function waitForMain(home: string, signal: AbortSignal): Promise<boolean> {
  const path = marker(home, process.ppid)
  let watcher: FSWatcher | undefined
  const done = Promise.withResolvers<void>()
  const finish = (): void => { done.resolve() }
  try {
    if (released(path)) return true
    watcher = watch(home, { persistent: false }, () => {
      try { if (released(path)) finish() } catch (_error) { finish() }
    })
    watcher.on('error', finish)
    signal.addEventListener('abort', finish, { once: true })
    if (!signal.aborted && !released(path)) await done.promise
    return released(path)
  } catch (_error) {
    return false
  } finally {
    signal.removeEventListener('abort', finish)
    watcher?.close()
  }
}

// Mirrors desktop-integration's account-scope.ts. A missing or mismatched Host grant never allows Main to send.
function accountHome(userData: string, account: InsightTelemetryAccountContext): string {
  const scope = createHash('sha256').update(`insight-account-v1\0${account.environment}\0${account.userId}`).digest('hex').slice(0, 32)
  return join(userData, 'insight', 'accounts', scope, 'harness')
}

/** Main can receive observations before login, after revocation, and while the Host is restarting. */
export class DesktopPolicy implements InsightDeliveryPolicy {
  private home: string | undefined
  private revision: string | undefined
  private watcher: FSWatcher | undefined
  private failed = false

  /** @param userData - Electron's product-specific userData directory.
   * @param revoke - invalidate all queued and in-flight observations.
   */
  constructor(private readonly userData: string, private readonly revoke: () => void) {}

  accept(account: InsightTelemetryAccountContext | undefined): boolean {
    const home = account?.userId ? accountHome(this.userData, account) : undefined
    if (home !== this.home) {
      this.dispose()
      if (home !== undefined) {
        try { clearStaleMarker(home) } catch (_error) {
          if (!this.failed) process.emitWarning('Insight Main could not inspect its previous analytics marker. Telemetry is paused.')
          this.failed = true
          return false
        }
      }
      this.home = home
    }
    if (home === undefined) return false
    const current = this.permission()
    if (this.revision === current) return current !== undefined
    this.release()
    if (current === undefined) return false
    try {
      if (!this.watcher) this.observe(home)
      writeFileSync(marker(home, process.pid), String(performance.timeOrigin), { mode: 0o600, flag: 'wx' })
    } catch (_error) {
      if (!this.failed) process.emitWarning('Insight Main could not register for policy changes. Telemetry is paused.')
      this.failed = true
      return false
    }
    this.revision = current
    return this.canSend()
  }

  canSend(): boolean {
    if (this.revision === undefined) return false
    if (this.revision === this.permission()) return true
    this.release()
    return false
  }

  dispose(): void {
    this.watcher?.close()
    this.watcher = undefined
    this.release()
    this.home = undefined
  }

  private release(): void {
    if (this.revision === undefined || this.home === undefined) return
    this.revision = undefined
    this.revoke()
    try { unlinkSync(marker(this.home, process.pid)) } catch (_error) {
      process.emitWarning('Insight Main could not confirm telemetry shutdown.')
    }
  }

  private permission(): string | undefined {
    if (this.home === undefined) return undefined
    try {
      const value = read(this.home)
      this.failed = false
      if (value?.enabled && value.mainPid === process.pid) return value.revision
    } catch (_error) {
      if (!this.failed) process.emitWarning('Insight analytics preference is unreadable. Main telemetry is paused.')
      this.failed = true
    }
    return undefined
  }

  private observe(home: string): void {
    const watcher = watch(home, { persistent: false }, (_event, name) => {
      if (this.watcher === watcher && (name === null || name === filename)) this.canSend()
    })
    this.watcher = watcher
    watcher.on('error', () => {
      if (this.watcher === watcher) this.dispose()
    })
  }
}
