/** Product update admission and confirmation operate without Electron or desktop-owned types. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  InsightUpdateCoordinator, type InsightUpdateCoordinatorState, type InsightUpdateDriver,
  type InsightUpdateFeedIdentity, type InsightUpdateNativeEvents,
} from '../src/desktop/update/coordinator.ts'
import {
  assertInsightUpdateMetadata, insightUpdateAssetIdentity, matchesInsightUpdateAsset,
  type InsightUpdateAssetMetadata,
} from '../src/desktop/update/candidate.ts'
import { insightNativeUpdateState } from '../src/desktop/update/controller.ts'

interface NativeState extends InsightUpdateCoordinatorState {
  readonly technicalDetails?: string
  readonly failedOperation?: 'check' | 'download' | 'install' | 'configuration'
  readonly downloadFailure?: 'space' | 'permission' | 'busy'
}

interface CheckResult {
  readonly state: NativeState
  readonly metadata?: InsightUpdateAssetMetadata
}

function metadata(version = '1.1.0', url = 'insight.zip', sha512 = 'signed-hash', size = 42): InsightUpdateAssetMetadata {
  return { version, files: [{ url, sha512, size }] }
}

const disposers: (() => void)[] = []
afterEach(() => { for (const dispose of disposers.splice(0)) dispose() })

function fixture() {
  const checks: {
    feed: InsightUpdateFeedIdentity
    events: InsightUpdateNativeEvents<NativeState>
    result: ReturnType<typeof Promise.withResolvers<CheckResult>>
    download: ReturnType<typeof vi.fn<(version: string) => Promise<NativeState>>>
    install: ReturnType<typeof vi.fn<(version: string) => Promise<NativeState>>>
    dispose: ReturnType<typeof vi.fn<() => void>>
  }[] = []
  const published: (NativeState | { readonly phase: 'idle' })[] = []
  const driver: InsightUpdateDriver<InsightUpdateFeedIdentity, NativeState> = {
    create(feed, events) {
      const result = Promise.withResolvers<CheckResult>()
      const download = vi.fn(async (version: string): Promise<NativeState> => {
        const state: NativeState = { phase: 'ready', version }
        events.publish(state)
        return state
      })
      const install = vi.fn(async (version: string): Promise<NativeState> => ({ phase: 'installing', version }))
      const dispose = vi.fn<() => void>()
      checks.push({ feed, events, result, download, install, dispose })
      return {
        async check() {
          const checked = await result.promise
          events.checked(checked.metadata)
          events.publish(checked.state)
          return checked.state
        },
        download, install, dispose,
      }
    },
  }
  const coordinator = new InsightUpdateCoordinator((state) => { published.push(state) }, driver)
  disposers.push(() => coordinator.dispose())
  return { coordinator, checks, published }
}

const stable: InsightUpdateFeedIdentity = { id: 'stable', allowPrerelease: false }
const candidate: InsightUpdateFeedIdentity = { id: 'candidate', allowPrerelease: true }

describe('Insight product update coordinator', () => {
  it('preserves native diagnostics and translates only configuration failure ownership', async () => {
    const f = fixture()
    const pending = f.coordinator.check(true, stable)
    await vi.waitFor(() => expect(f.checks).toHaveLength(1))
    const check = f.checks[0]!
    const state: NativeState = { phase: 'error', failedOperation: 'configuration',
      technicalDetails: 'native transport details', downloadFailure: 'space' }
    check.result.resolve({ state })
    await expect(pending).resolves.toBe(state)
    expect(f.coordinator.state).toBe(state)
    expect(insightNativeUpdateState(state)).toEqual({ ...state, failedOperation: 'check' })
    expect(insightNativeUpdateState({ phase: 'idle' })).toEqual({ phase: 'idle' })
    expect(insightNativeUpdateState({ ...state, failedOperation: 'download' })).toEqual({ ...state, failedOperation: 'download' })
  })

  it('serializes distinct manual sources, retires the old native owner, and admits only the selected payload', async () => {
    const f = fixture()
    const first = f.coordinator.check(false, stable)
    await vi.waitFor(() => expect(f.checks).toHaveLength(1))
    const same = f.coordinator.check(true, stable)
    const automatic = f.coordinator.check(false, candidate)
    const next = f.coordinator.check(true, candidate)
    const initial = f.checks[0]!
    const firstMetadata = metadata()
    initial.result.resolve({ state: { phase: 'available', version: firstMetadata.version }, metadata: firstMetadata })
    await Promise.all([first, same, automatic])
    await vi.waitFor(() => expect(f.checks).toHaveLength(2))
    expect(initial.dispose).toHaveBeenCalledOnce()
    const selected = f.checks[1]!
    const selectedMetadata = metadata('1.2.0-rc.1')
    selected.result.resolve({ state: { phase: 'available', version: selectedMetadata.version }, metadata: selectedMetadata })
    await next
    expect(selected.events.acceptsDownloaded(firstMetadata)).toBe(false)
    expect(selected.events.acceptsDownloaded(selectedMetadata)).toBe(true)
    const downloads = [f.coordinator.download(selectedMetadata.version), f.coordinator.download(selectedMetadata.version)]
    await Promise.all(downloads)
    expect(selected.download).toHaveBeenCalledExactlyOnceWith(selectedMetadata.version)
    expect(initial.download).not.toHaveBeenCalled()
    await expect(f.coordinator.install('1.2.0-rc.2')).rejects.toMatchObject({ code: 'INSIGHT_UPDATE_NOT_READY' })
    await f.coordinator.install(selectedMetadata.version)
    expect(selected.install).toHaveBeenCalledExactlyOnceWith(selectedMetadata.version)
  })

  it('invalidates confirmations on dismissal and suppresses native publications after disposal', async () => {
    const f = fixture()
    const first = f.coordinator.check(true, stable)
    await vi.waitFor(() => expect(f.checks).toHaveLength(1))
    const checked = metadata()
    f.checks[0]!.result.resolve({ state: { phase: 'available', version: checked.version }, metadata: checked })
    await first
    const revision = f.coordinator.revision
    expect(f.coordinator.dismissAvailable(checked.version)).toEqual({ phase: 'idle' })
    const second = f.coordinator.check(true, stable)
    await vi.waitFor(() => expect(f.checks).toHaveLength(2))
    const replacement = f.checks[1]!
    replacement.result.resolve({ state: { phase: 'available', version: checked.version }, metadata: checked })
    await second
    await f.coordinator.download(checked.version, revision)
    expect(replacement.download).not.toHaveBeenCalled()
    f.coordinator.dispose()
    const publishedCount = f.published.length
    replacement.events.publish({ phase: 'ready', version: checked.version })
    expect(f.published).toHaveLength(publishedCount)
    await expect(f.coordinator.check(true, stable)).rejects.toMatchObject({ code: 'INSIGHT_UPDATE_DISPOSED' })
  })
})

describe('Insight checked update assets', () => {
  it.each([
    metadata('1.1.1'), metadata('1.1.0', 'replacement.zip'), metadata('1.1.0', 'insight.zip', 'replacement-hash'),
    metadata('1.1.0', 'insight.zip', 'signed-hash', 43),
  ])('rejects a completion when any checked payload identity field changes', (replacement) => {
    const expected = insightUpdateAssetIdentity(metadata())
    expect(matchesInsightUpdateAsset(metadata(), expected)).toBe(true)
    expect(matchesInsightUpdateAsset(replacement, expected)).toBe(false)
    expect(matchesInsightUpdateAsset({ version: '1.1.0', files: [] }, expected)).toBe(false)
  })

  it('retains stable-source and missing-payload diagnostic codes', () => {
    expect(() => assertInsightUpdateMetadata(metadata('1.1.0-rc.1'), false))
      .toThrow(expect.objectContaining({ code: 'INSIGHT_UPDATE_METADATA_INVALID', message: 'desktop update: stable feed contains a prerelease' }))
    expect(() => assertInsightUpdateMetadata(metadata('1.1.0-rc.1'), true)).not.toThrow()
    expect(() => insightUpdateAssetIdentity({ version: '1.1.0', files: [] }))
      .toThrow(expect.objectContaining({ code: 'INSIGHT_UPDATE_METADATA_INVALID', message: 'desktop update: custom provider returned no update asset' }))
  })
})
