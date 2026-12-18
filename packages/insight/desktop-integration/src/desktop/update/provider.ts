/** Immutable native-provider metadata derived only from authenticated Insight releases. */
import type { InsightUpdateMetadata, ResolvedInsightUpdate } from './source.ts'

type ProviderMetadata = Omit<InsightUpdateMetadata, 'releaseDate' | 'releaseName' | 'minimumSystemVersion'> & {
  readonly releaseDate: string
  readonly releaseName?: string
  readonly minimumSystemVersion?: string
}

/**
 * Preserve authenticated OS requirements and expose only the manifest-selected payload.
 * @param resolved - Release whose pointer, manifest and metadata have already been verified.
 * @returns Frozen updater metadata retained by the native provider for download identity checks.
 */
export function insightUpdateProviderMetadata(resolved: ResolvedInsightUpdate): ProviderMetadata {
  const file = Object.freeze({
    url: resolved.payloadAsset.name,
    sha512: resolved.payloadAsset.sha512,
    size: resolved.payloadAsset.size,
  })
  const { releaseDate, releaseName, minimumSystemVersion, ...requiredMetadata } = resolved.metadata
  const info: ProviderMetadata = {
    ...requiredMetadata, version: resolved.version, files: [file],
    releaseDate: releaseDate ?? '1970-01-01T00:00:00.000Z',
    ...(releaseName === undefined ? {} : { releaseName }),
    ...(minimumSystemVersion === undefined ? {} : { minimumSystemVersion }),
  }
  Object.freeze(info.files)
  Object.freeze(info)
  return info
}
