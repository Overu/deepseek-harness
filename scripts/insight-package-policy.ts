/** Private Insight product inputs delivered by Desktop rather than the public npm release. */

/** Exact source directories and retained loader identities for the Insight distribution. */
export const INSIGHT_PRODUCT_PACKAGES: Readonly<Record<string, string>> = {
  'packages/insight/desktop-integration': '@insight-ai/desktop-integration',
  'packages/insight/plugin-center': '@insight-ai/plugin-center',
  'packages/insight/canvas': '@insight-ai/desktop-canvas-plugin',
  'packages/insight/media-upload': '@insight-ai/desktop-media-upload-plugin',
  'packages/insight/session-share': '@insight-ai/session-share',
  'packages/insight/memory-evolve': 'dsh-memory-evolve',
  'packages/insight/prompt-enhance': 'dsh-prompt-enhance',
  'packages/insight/product-analytics': '@insight-ai/product-analytics',
  'packages/insight/skill-center': '@insight-ai/skill-center',
  'packages/insight/builtin-skill-extensions': '@insight-ai/builtin-skill-extensions',
}

/** Private plugins installed by Desktop outside the default product. */
export const INSIGHT_PRODUCT_ROLES = {
  'packages/insight/plugin-center': { category: 'insight-product', reason: 'Account-scoped maintenance of the independently distributed Insight plugin center.' },
  'packages/insight/canvas': { category: 'insight-product', reason: 'Required by the Insight distribution; the official Desktop composition remains unchanged.' },
  'packages/insight/media-upload': { category: 'insight-product', reason: 'Required authenticated attachment upload tool for the Insight Desktop distribution.' },
  'packages/insight/session-share': { category: 'insight-product', reason: 'Built-in read-only conversation sharing for Insight Desktop.' },
  'packages/insight/memory-evolve': { category: 'insight-product', reason: 'Fixed private memory source for the Insight distribution.' },
  'packages/insight/prompt-enhance': { category: 'insight-product', reason: 'Fixed private composer enhancement source for the Insight distribution.' },
  'packages/insight/product-analytics': { category: 'insight-product', reason: 'Product event collection and authenticated OTLP delivery for the Insight distribution.' },
  'packages/insight/skill-center': { category: 'insight-product', reason: 'Required account platform skill management for the Insight distribution.' },
  'packages/insight/builtin-skill-extensions': { category: 'insight-product', reason: 'Required built-in skill workflow guidance for the Insight Desktop distribution.' },
} as const

/** Product services in the generated relationship graph. */
export const INSIGHT_SERVICE_ROLES = [
  {
    key: 'insightAnalytics',
    pkg: '@insight-ai/product-analytics',
    title: 'Insight product analytics',
    mode: 'service',
    note: 'Accepts approved events under one live collection policy and owns authenticated OTLP delivery for the Insight distribution.',
  },
  {
    key: 'insightPlatformSkills',
    pkg: '@insight-ai/skill-center',
    title: 'Account platform skill installations',
    mode: 'service',
    consumers: ['@insight-ai/desktop-integration'],
    note: 'Owns account-local installation records and cancellable skill management; registers only committed payloads with the skill registry.',
  },
  {
    key: 'insightAccount',
    pkg: '@insight-ai/desktop-integration',
    title: 'Insight account credential access',
    mode: 'service',
    note: 'Provides bounded, cancellable access to the Desktop Main-owned token for trusted Host plugins without a Remote, browser, or HTTP surface.',
  },
] satisfies { key: string; pkg: string; title: string; mode: 'service'; consumers?: string[]; note: string }[]

/** Documentation owners for product services. */
export const INSIGHT_SERVICE_PAGES = {
  insightAnalytics: 'insight.md',
  insightAccount: 'insight.md',
  insightPlatformSkills: 'insight.md',
} as const

/** Documentation owners for Insight service types. */
export const INSIGHT_TYPE_PAGES = {
  InsightAccountProfile: 'insight.md',
  InsightMetricInput: 'insight.md',
  InsightQueryPage: 'insight.md',
  InsightSessionSummary: 'insight.md',
  InsightSessionPage: 'insight.md',
  InsightErrorObservation: 'insight.md',
  InsightAnalyticsEvent: 'insight.md',
  InsightAnalyticsEventId: 'insight.md',
  InsightEventMap: 'insight.md',
  InsightSkillId: 'insight.md',
  SkillIdentity: 'insight.md',
  PlatformSkillKey: 'insight.md',
  PlatformSkillRemovalRequest: 'insight.md',
  InstalledPlatformSkill: 'insight.md',
  PlatformSkillInstallProgress: 'insight.md',
  PlatformSkillInstallRequest: 'insight.md',
  PlatformSkillOperationId: 'insight.md',
  PlatformSkillOperationSettlement: 'insight.md',
  PlatformSkillSnapshot: 'insight.md',
} as const

/** Runtime imports that must share the installed Host instance. */
export const INSIGHT_PEER_EXPORTS = {
  // Main uses the installed sender. Host capture shares the active telemetry service and workspace schema.
  '@insight-ai/product-analytics/desktop': ['createInsightDesktopTelemetry'],
  '@deepseek-ai/dsh-session-telemetry': ['SessionTelemetryBackend'],
  '@deepseek-ai/dsh-workspace': ['workspaceDomainState'],
  // Product skill providers share the Host's filesystem implementation and lifecycle.
  '@deepseek-ai/dsh-skill-filesystem': ['FileSystemSkillProvider'],
  // The managed Gateway shares the Host's adapter classes, errors, and model-profile resolution.
  '@deepseek-ai/dsh-llm': ['HarnessError', 'LlmAdapter', 'LlmError', 'resolveImageAttachmentAccess'],
  '@deepseek-ai/dsh-llm-deepseek': ['resolveAdapterOptions'],
  '@deepseek-ai/dsh-llm-pi-ai': ['Config', 'PiAiAdapter'],
  '@deepseek-ai/dsh-llm/assistant-stream': ['assembleAssistantStream', 'lastAssistantStreamChunk'],
  '@deepseek-ai/dsh-web-search-deepseek': ['DeepSeekSearchProvider'],
  // Skill discovery follows the installed Host's home directory resolution.
  '@deepseek-ai/dsh-home-paths': ['resolveAgentsHome'],
  // Insight plugins share the installed account and proxy error classes and deployment settings.
  '@insight-ai/desktop-integration/host': [
    'InsightHttpClient', 'InsightRequestNotSentError',
    'InsightAccountAccessError', 'InsightSkillProxyError', 'createInsightSkillProxyRequest',
    'desktopServiceEnvironment', 'skillProxyServiceBaseUrl', 'uploadCenterServiceBaseUrl',
  ],
} as const

/** Menu sources where the plugin creation preset has the same name as the Cordis module. */
export const INSIGHT_PRESET_FILES = [
  'packages/insight/desktop-integration/src/client/entry-menus.ts',
  'packages/insight/desktop-integration/tests/entry-menus.client.spec.tsx',
] as const

/** Reviewed, stateless ID constructors and storage descriptors used by private plugins. */
const safeExports = {
  '@insight-ai/plugin-center': ['mountCenterUpdate'],
  '@deepseek-ai/dsh-llm': ['ReasoningEffortId'],
  '@deepseek-ai/dsh-session': ['SessionId', 'isAppendSurfaceEvent'],
  '@deepseek-ai/dsh-attachment': ['AttachmentId'],
  '@deepseek-ai/dsh-storage-domain': ['domainTable'],
} as const

type Exports = Readonly<Record<string, readonly string[]>>

/**
 * Extend upstream export lists without replacing existing entries or broadening a whole package.
 * @param upstream - Default Host imports safe to resolve independently.
 * @returns The combined per-export policy for the workspace.
 */
export function withInsightSafeExports(upstream: Exports): Exports {
  const combined = { ...upstream }
  for (const [name, values] of Object.entries(safeExports)) {
    combined[name] = [...new Set([...(upstream[name] ?? []), ...values])].sort()
  }
  return combined
}
