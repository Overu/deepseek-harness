/** One account Host owns updates across renderer disconnects and unloading the enterprise center. */
import { randomUUID } from 'node:crypto'
import semver from 'semver'
import type { CenterStatus } from '../shared/center-update.ts'
import { CenterApiError, type CenterApi, type CenterCandidate } from './plugin-center-api.ts'
import { CenterStore, packageKey, type CenterArtifact, type CenterJournal } from './center-state.ts'
import { inspectCenter, replaceCenter, type CenterLocal, type CenterManager } from './center-bundle.ts'

type Action = 'startup' | 'retry' | 'check' | 'apply' | 'load-error'
type Phase = CenterStatus['phase']
type Offer = { candidate: CenterCandidate; id: string; current: string }

const paused = '同一推荐包连续修复失败，已暂停自动修复。可手动重试或等待后台发布新推荐包'
const restart = '请重启因赛 AI，重启后将确认插件中心是否加载成功'

function addFailure(state: CenterJournal, target: CenterArtifact): number {
  const key = packageKey(target)
  const count = Math.min(2, (state.failures[key] ?? 0) + 1)
  state.failures[key] = count
  return count
}

function matches(local: CenterLocal, target: CenterArtifact, store: CenterStore): boolean {
  return local.version === target.pluginVersion && local.source === store.path(target)
}

export class CenterUpdate {
  private readonly lifetime = new AbortController()
  private operation: Promise<void> | undefined
  private businessBusy = false
  private attempted = false
  private offer: Offer | undefined
  private snapshot: CenterStatus = { protocolVersion: 1, phase: 'idle' }
  private observation: { version?: string } | undefined

  constructor(private readonly manager: CenterManager, private readonly api: CenterApi,
    private readonly store: CenterStore, private readonly hot: () => boolean) {}

  get status(): CenterStatus { return this.snapshot }

  /** Reserve mutations for a business plugin until its own transaction releases the reservation. */
  beginBusinessChange(): () => void {
    if (this.businessBusy || this.operation || this.lifetime.signal.aborted || this.snapshot.phase === 'restart-required') {
      throw new Error('插件中心正在更新，请稍后重试')
    }
    this.businessBusy = true
    return () => {
      this.businessBusy = false
      this.flushObservation()
    }
  }

  start(): void { this.launch('startup') }

  async dispose(): Promise<void> {
    this.lifetime.abort()
    await this.operation
  }

  /** Wait for the current account operation, including a client report queued during a package change. */
  async settled(): Promise<CenterStatus> {
    while (this.operation) await this.operation
    return this.status
  }

  /** Reject stale approvals and concurrent mutations before scheduling any work. */
  launch(action: Action, candidateId?: string): boolean {
    if (this.lifetime.signal.aborted || this.operation || this.businessBusy || this.snapshot.phase === 'restart-required') return false
    const offer = this.offer
    if (action === 'apply' && (!offer || offer.id !== candidateId)) return false
    this.offer = undefined
    const operationId = randomUUID()
    this.snapshot = { protocolVersion: 1, phase: 'checking', operationId, message: '正在检查插件中心' }
    if (action === 'apply' && offer) this.set('installing', '正在更新插件中心', offer.current, offer.candidate)
    this.track(this.reconcile(action, offer, operationId))
    return true
  }

  /** Renderer failures and successful mounts can arrive before the installer settles. */
  observe(version?: string): void {
    this.observation = version === undefined ? {} : { version }
    this.flushObservation()
  }

  private flushObservation(): void {
    if (!this.observation || this.operation || this.businessBusy || this.lifetime.signal.aborted) return
    const { version } = this.observation
    this.observation = undefined
    if (this.status.phase === 'restart-required') return
    if (!version) this.launch('load-error')
    else this.track(this.confirmPage(version))
  }

  private track(job: Promise<void>): void {
    this.operation = job.catch((error: unknown) => {
      if (this.lifetime.signal.aborted) return
      const message = error instanceof CenterApiError ? error.message : '无法完成插件中心操作，请检查本地安装状态后重试'
      this.set('unavailable', message, this.status.currentVersion)
    }).finally(() => {
      this.operation = undefined
      this.flushObservation()
    })
  }

  private set(phase: Phase, message: string, version?: string, target?: CenterArtifact): void {
    const operationId = this.snapshot.operationId
    this.snapshot = {
      protocolVersion: 1, phase, message,
      canRetry: ['paused', 'failed', 'unavailable'].includes(phase),
      ...(operationId && { operationId }),
      ...(version && { currentVersion: version }),
      ...(target && { targetVersion: target.pluginVersion }),
      ...(this.offer && { candidateId: this.offer.id }),
    }
  }

  private async confirmPage(version: string): Promise<void> {
    const state = await this.store.read()
    const reenabled = this.status.phase === 'disabled'
    if (!state.probe && !state.clientFailure && !reenabled) return
    const local = await inspectCenter(this.manager)
    if (local.kind !== 'active' || version !== local.version || state.pending) return
    if (state.probe && matches(local, state.probe, this.store)) {
      Reflect.deleteProperty(state.failures, packageKey(state.probe))
      delete state.probe
    }
    const recovered = state.clientFailure === version
    delete state.clientFailure
    const previous = state.previous
    delete state.previous
    await this.store.save(state)
    if (previous) await this.store.discard(previous, state, local.source)
    if (reenabled || recovered) this.set('idle', '插件中心已加载', version)
  }

  private async reconcile(action: Action, offer: Offer | undefined, id: string): Promise<void> {
    const signal = this.lifetime.signal
    const state = await this.store.read()
    const local = await inspectCenter(this.manager)
    signal.throwIfAborted()
    const { version } = local
    this.set('checking', '正在检查插件中心', version)
    if (local.kind === 'disabled') {
      this.set('disabled', '插件中心已停用，可在已安装插件中启用', version)
      return
    }
    if (local.kind === 'unknown') {
      this.set('unavailable', '暂时无法确认插件中心加载状态，请稍后重试', version)
      return
    }
    if (state.pending) {
      const { target, restoring, operationId } = state.pending
      this.snapshot.operationId = operationId
      if (local.kind === 'active' && matches(local, target, this.store)) {
        await this.commit(state, target, restoring)
      } else {
        await this.fail(state, target, restoring, operationId)
      }
      return
    }
    if (action === 'load-error') {
      // An explicit uninstall while the renderer is still open takes effect until the next launch.
      if (local.kind !== 'active' || !version) {
        this.set('idle', '插件中心未加载')
        return
      }
      state.clientFailure = version
      if (state.probe && matches(local, state.probe, this.store)) {
        const failures = addFailure(state, state.probe)
        delete state.probe
        if (state.previous) {
          state.good = state.previous
          delete state.previous
          await this.restore(state, state.good, id)
          return
        }
        if (failures === 2 && this.attempted) {
          await this.store.save(state)
          this.set('paused', paused, version)
          return
        }
      }
      await this.store.save(state)
    }
    const healthy = local.kind === 'active' && !!version && version !== state.clientFailure
    if (action === 'check' || action === 'apply') {
      if (!healthy || !version || !semver.valid(version)) {
        this.set('failed', '请先修复插件中心', version)
        return
      }
      const candidate = await this.api.recommended(signal)
      if (action === 'check') {
        if (!semver.gt(candidate.pluginVersion, version)) {
          const changed = candidate.pluginVersion === version && state.good && state.good.sha256 !== candidate.sha256
          this.set('current', changed ? '同版本制品已变化，保留当前版本' : '已是当前内核的最新可用版本', version)
          return
        }
        this.offer = { candidate, current: version, id: randomUUID() }
        this.set('available', '发现可用更新', version, candidate)
        return
      }
      if (!offer || offer.current !== version || offer.candidate.versionId !== candidate.versionId
        || packageKey(offer.candidate) !== packageKey(candidate) || offer.candidate.fileSize !== candidate.fileSize
        || !semver.gt(candidate.pluginVersion, version)) {
        this.set('unavailable', '推荐版本已变化，请重新检查更新', version)
        return
      }
      if (!state.good || !matches(local, state.good, this.store) || !await this.store.intact(state.good)) {
        this.set('failed', '当前版本没有可验证的恢复包，已保留现有安装', version)
        return
      }
      return this.install(state, local, candidate, id, false)
    }
    if (healthy) {
      this.set('idle', '插件中心已加载', version)
      return
    }
    if (action !== 'retry' && this.attempted) {
      this.set('failed', '插件中心未能加载，可手动重试', version)
      return
    }
    this.attempted = true
    const candidate = await this.api.recommended(signal)
    if (action !== 'retry' && state.failures[packageKey(candidate)] === 2) {
      this.set('paused', paused, version, candidate)
      return
    }
    await this.install(state, local, candidate, id, local.kind !== 'missing')
  }

  private async install(state: CenterJournal, local: CenterLocal, candidate: CenterCandidate, id: string, repair: boolean): Promise<void> {
    const signal = this.lifetime.signal
    const message = repair ? '正在自动修复插件中心' : '正在安装插件中心'
    this.set(repair ? 'repairing' : 'installing', message, local.version, candidate)
    let data: Uint8Array
    try {
      data = await this.api.download(candidate, signal)
    } catch (error) {
      if (!(error instanceof CenterApiError) || !error.countFailure) throw error
      const count = addFailure(state, candidate)
      await this.store.save(state)
      if (count === 2) {
        this.set('paused', paused, local.version, candidate)
        return
      }
      this.set('failed', error.message, local.version, candidate)
      return
    }
    signal.throwIfAborted()
    const latest = await inspectCenter(this.manager)
    if (latest.kind !== local.kind || latest.source !== local.source || latest.version !== local.version) {
      this.set('unavailable', '本地安装状态已变化，请重新检查', latest.version)
      return
    }
    const target = await this.store.stage(candidate, data)
    await this.switchVersion(state, target, local, id, false)
  }

  private async switchVersion(state: CenterJournal, target: CenterArtifact, local: CenterLocal,
    id: string, restoring: boolean): Promise<void> {
    const signal = this.lifetime.signal
    signal.throwIfAborted()
    state.pending = { operationId: id, target, restoring }
    await this.store.save(state)
    try {
      const needsRestart = await replaceCenter(this.manager, this.store, target, local, this.hot(), id, signal)
      if (needsRestart) {
        this.set('restart-required', restart, local.version, target)
        return
      }
      const installed = await inspectCenter(this.manager)
      if (installed.kind === 'unknown') {
        this.set('restart-required', restart, local.version, target)
        return
      }
      if (installed.kind !== 'active' || !matches(installed, target, this.store)) throw new Error('Center did not load')
    } catch (error) {
      // A shutdown between removal and install leaves the intent for the next account Host.
      if (signal.aborted) throw error
      await this.fail(state, target, restoring, id)
      return
    }
    await this.commit(state, target, restoring)
  }

  private async commit(state: CenterJournal, target: CenterArtifact, restoring: boolean): Promise<void> {
    const stale = state.previous
    const old = state.good
    if (old && old.sha256 !== target.sha256 && !restoring) state.previous = old
    if (!state.clientFailure) Reflect.deleteProperty(state.failures, packageKey(target))
    state.good = target
    state.probe = target
    delete state.pending
    delete state.clientFailure
    await this.store.save(state)
    if (stale) await this.store.discard(stale, state, this.store.path(target))
    if (restoring) {
      this.set('failed', '更新失败，已恢复上次可用版本', target.pluginVersion)
      this.snapshot.canRetry = false
    } else this.set('installed', '插件中心已安装并加载', target.pluginVersion)
  }

  private async fail(state: CenterJournal, target: CenterArtifact, restoring: boolean, id: string): Promise<void> {
    const count = restoring ? 0 : addFailure(state, target)
    delete state.pending
    const local = await inspectCenter(this.manager)
    const old = state.good
    if (!restoring && old && old.sha256 !== target.sha256 && local.kind !== 'disabled'
      && (local.kind === 'missing' || local.source === this.store.path(target)) && await this.store.intact(old)) {
      await this.restore(state, old, id)
    } else {
      await this.store.save(state)
      const message = restoring ? '恢复失败，请手动重试' : '插件中心安装失败，请手动重试'
      if (count === 2) this.set('paused', paused, local.version, target)
      else this.set('failed', message, local.version, target)
    }
    await this.store.discard(target, state, (await inspectCenter(this.manager)).source)
  }

  private async restore(state: CenterJournal, old: CenterArtifact, id: string): Promise<void> {
    const local = await inspectCenter(this.manager)
    if (!await this.store.intact(old) || local.kind === 'disabled' || local.kind === 'unknown') {
      await this.store.save(state)
      this.set('failed', '无法安全恢复上次版本，请手动重试', local.version)
      return
    }
    this.set('repairing', '正在恢复上次可用版本', local.version, old)
    await this.switchVersion(state, old, local, id, true)
  }
}
