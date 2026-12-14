/** Exact checked payload identity and product update admission failures. */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Native metadata fields needed to bind a confirmation to the signed payload. */
export interface InsightUpdateAssetMetadata {
  readonly version: string
  readonly files: readonly { readonly url: string; readonly sha512: string; readonly size?: number }[]
}

/** The source and payload selected by one completed check. */
export interface InsightUpdateCandidate {
  readonly version: string
  readonly feedId: string
  readonly assetIdentity: string
}

type InsightUpdateFailureCode = 'INSIGHT_UPDATE_BUSY' | 'INSIGHT_UPDATE_STALE' | 'INSIGHT_UPDATE_UNAVAILABLE'
  | 'INSIGHT_UPDATE_NOT_READY' | 'INSIGHT_UPDATE_DISPOSED' | 'INSIGHT_UPDATE_METADATA_INVALID'

/** Source admission and product confirmation failures. */
export class InsightUpdateError extends HarnessError {
  /**
   * @param code - Stable product failure code.
   * @param message - Existing native diagnostic text.
   */
  constructor(code: InsightUpdateFailureCode, message: string) { super(message, code) }
}

/**
 * Reject prereleases on stable sources and metadata without a downloadable asset.
 * @param info - Check result from the native updater.
 * @param allowPrerelease - Whether the selected source permits candidate versions.
 */
export function assertInsightUpdateMetadata(info: InsightUpdateAssetMetadata, allowPrerelease: boolean): void {
  if (!allowPrerelease && info.version.includes('-')) {
    throw new InsightUpdateError('INSIGHT_UPDATE_METADATA_INVALID', 'desktop update: stable feed contains a prerelease')
  }
  insightUpdateAssetIdentity(info)
}

/**
 * Capture exact version, URL, digest and byte count, in the native file order.
 * @param info - Check or completion metadata supplied by the native updater.
 * @returns Stable identity of every checked payload field.
 */
export function insightUpdateAssetIdentity(info: InsightUpdateAssetMetadata): string {
  if (!Array.isArray(info.files) || info.files.length === 0) {
    throw new InsightUpdateError('INSIGHT_UPDATE_METADATA_INVALID', 'desktop update: custom provider returned no update asset')
  }
  return JSON.stringify({ version: info.version, files: info.files.map((file: InsightUpdateAssetMetadata['files'][number]) => ({
    url: file.url, sha512: file.sha512, size: file.size,
  })) })
}

/**
 * Malformed completion metadata cannot authorize installation.
 * @param info - Download completion metadata.
 * @param expected - Exact selected payload identity.
 * @returns Whether the completion matches the selected payload.
 */
export function matchesInsightUpdateAsset(info: InsightUpdateAssetMetadata, expected: string): boolean {
  try { return insightUpdateAssetIdentity(info) === expected } catch (_invalidMetadata) { return false }
}
