/** Product bundles retained across desktop startup and profile recovery. */
export const INSIGHT_REQUIRED_BUNDLES: readonly string[] = [
  '@insight-ai/desktop-integration',
  '@insight-ai/desktop-canvas-plugin',
  '@insight-ai/desktop-media-upload-plugin',
  '@insight-ai/session-share',
  'dsh-memory-evolve',
  'dsh-prompt-enhance',
  '@insight-ai/skill-center',
  '@insight-ai/product-analytics',
  '@insight-ai/builtin-skill-extensions',
]

/** Values fixed for the authenticated account's Host. */
export interface InsightHostEnvironmentOptions {
  readonly dshHome: string
  readonly serviceEnvironment: string
  readonly productVersion: string
  readonly skillProxyNode: string
  readonly legacySkillDirectory: string
}

/**
 * Remove product-owned inherited variables and apply the active Insight account's Host values.
 * @param inherited - Environment read from the login shell.
 * @param insight - Active account and product paths, or undefined for the official product.
 * @returns The Host environment for the selected product.
 */
export function insightHostEnvironment(inherited: NodeJS.ProcessEnv, insight?: InsightHostEnvironmentOptions): NodeJS.ProcessEnv {
  const filtered = Object.fromEntries(Object.entries(inherited).filter(([key]) => {
    const normalized = key.toUpperCase()
    return normalized !== 'DSH_PRODUCT_REQUIRED_BUNDLES' && normalized !== 'DSH_INSIGHT_SKILL_PROXY_NODE'
      && !(insight !== undefined && (normalized === 'DSH_BUNDLED_SKILL_DIR' || normalized === 'DSH_INSIGHT_LEGACY_SKILL_DIR'
        || normalized === 'DSH_INSIGHT_SERVICE_ENVIRONMENT' || normalized === 'INSIGHT_DESKTOP_VERSION'))
  }))
  if (insight === undefined) return filtered
  return { ...filtered, DSH_HOME: insight.dshHome, DSH_INSIGHT_SERVICE_ENVIRONMENT: insight.serviceEnvironment,
    INSIGHT_DESKTOP_VERSION: insight.productVersion,
    DSH_PRODUCT_REQUIRED_BUNDLES: JSON.stringify(INSIGHT_REQUIRED_BUNDLES), DSH_INSIGHT_SKILL_PROXY_NODE: insight.skillProxyNode,
    DSH_INSIGHT_LEGACY_SKILL_DIR: insight.legacySkillDirectory }
}
