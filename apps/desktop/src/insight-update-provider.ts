/** Adapt authenticated Insight metadata to electron-updater's public provider API. */
import electronUpdater, { type AppUpdater, type UpdateInfo, type ResolvedUpdateFileInfo } from 'electron-updater'
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js'
import { insightUpdateProviderMetadata, type ResolvedInsightUpdate } from '@insight-ai/desktop-integration/desktop'
import type { InsightUpdateFeed } from './insight-update-coordinator.ts'

const { Provider } = electronUpdater

/**
 * Bind one signed discovery operation to the updater instance retained for its later download.
 * @param track - Main-owned update channel.
 * @param resolve - Verifies the pointer, manifests and metadata before returning any file information.
 * @returns A trusted custom feed; no URL or provider configuration comes from a renderer.
 */
export function insightUpdateFeed(track: 'stable' | 'candidate', resolve: () => Promise<ResolvedInsightUpdate>): InsightUpdateFeed {
  class InsightProvider extends Provider<UpdateInfo> {
    private accepted: { info: UpdateInfo; resolved: ResolvedInsightUpdate } | undefined

    constructor(_options: InsightUpdateFeed['options'], _updater: AppUpdater, runtime: ProviderRuntimeOptions) {
      super({ ...runtime, isUseMultipleRangeRequest: false })
    }

    async getLatestVersion(): Promise<UpdateInfo> {
      const resolved = await resolve()
      const info = insightUpdateProviderMetadata(resolved)
      this.accepted = { info, resolved }
      return info
    }

    resolveFiles(info: UpdateInfo): ResolvedUpdateFileInfo[] {
      const accepted = this.accepted
      if (accepted === undefined || info !== accepted.info) throw new Error('Insight update: download metadata is not the verified check result')
      const file = accepted.info.files[0]
      if (file === undefined) throw new Error('Insight update: verified payload is missing')
      return [{ url: new URL(encodeURIComponent(accepted.resolved.payloadAsset.name), accepted.resolved.releaseBaseUrl), info: file }]
    }
  }
  return { id: `insight-${track}`, allowPrerelease: track === 'candidate', options: { provider: 'custom', updateProvider: InsightProvider } }
}
