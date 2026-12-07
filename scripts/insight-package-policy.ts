/** Private Insight product inputs delivered by Desktop rather than the public npm release. */

/** Exact source directories and retained loader identities for the Insight distribution. */
export const INSIGHT_PRODUCT_PACKAGES: Readonly<Record<string, string>> = {
  'packages/insight/desktop-integration': '@insight-ai/desktop-integration',
  'packages/insight/canvas': '@insight-ai/desktop-canvas-plugin',
  'packages/insight/media-upload': '@insight-ai/desktop-media-upload-plugin',
  'packages/insight/memory-evolve': 'dsh-memory-evolve',
  'packages/insight/prompt-enhance': 'dsh-prompt-enhance',
  'packages/insight/product-analytics': '@insight-ai/product-analytics',
  'packages/insight/skill-center': '@insight-ai/skill-center',
  'packages/insight/builtin-skill-extensions': '@insight-ai/builtin-skill-extensions',
}
