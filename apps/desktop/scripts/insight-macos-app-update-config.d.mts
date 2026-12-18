/** Insight update feed included in a signed macOS application. */
export interface InsightMacOSUpdateFeed {
  readonly publicUrl: string
  readonly channel: 'nightly' | 'latest'
}

/** Require the final publish provider to match the selected Insight feed. */
export function assertInsightMacOSPublishFeed(publish: unknown, update: InsightMacOSUpdateFeed): void

/** Write the Insight feed before signing. */
export function writeInsightMacOSUpdateConfig(resourcesDir: string, update: InsightMacOSUpdateFeed, updaterCacheDirName: string): Promise<void>

/** Verify the Insight feed in a signed application. */
export function verifyInsightMacOSUpdateConfig(appPath: string, update: InsightMacOSUpdateFeed, updaterCacheDirName?: string): Promise<void>
