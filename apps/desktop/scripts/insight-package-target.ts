/** Select the Insight product version and build flags independently of the bundled DSH version. */
import { resolveDesktopProduct } from '../src/product.ts'
import { INSIGHT_PACKAGING_APP_ID } from './insight-packaging.mjs'

/**
 * Resolve the customer-facing version without changing the version of the bundled DSH runtime.
 * @param environment - Packaging environment after its local or release settings are selected.
 * @param runtimeVersion - Desktop package version that the runtime declares.
 * @returns Explicit Insight product version, or the unchanged upstream Desktop version.
 */
export function resolveDesktopPackagingProductVersion(environment: NodeJS.ProcessEnv, runtimeVersion: string): string {
  const product = resolveDesktopProduct({ isPackaged: false, environment })
  return product.kind === 'insight' ? product.productVersion : runtimeVersion
}

/**
 * Select the requested build variant without inheriting developer controls from a previous invocation.
 * @param environment - Desktop packaging environment.
 * @param invocation - Validated command-line flags and platform.
 * @returns A fresh environment for this invocation.
 */
export function packageVariant(
  environment: NodeJS.ProcessEnv,
  invocation: { readonly insightRc: boolean; readonly unsigned: boolean; readonly target: { readonly platform: NodeJS.Platform } },
): NodeJS.ProcessEnv {
  const selected = Object.fromEntries(Object.entries(environment)
    .filter(([name]) => name.toUpperCase() !== 'DSH_INSIGHT_RC_BUILD'))
  for (const name of ['DSH_INSIGHT_ANALYTICS_OTLP_URL', 'DSH_INSIGHT_ANALYTICS_AUTHORIZATION']) {
    if (selected[name] === '') delete selected[name]
  }
  if (invocation.insightRc) {
    selected.DSH_INSIGHT_RC_BUILD = '1'
    selected.DSH_DESKTOP_PRODUCT = 'insight'
  }
  if (selected.DSH_DESKTOP_PRODUCT?.trim() === 'insight' && invocation.unsigned && invocation.target.platform !== 'win32') {
    selected.DSH_DESKTOP_APP_ID = INSIGHT_PACKAGING_APP_ID
  }
  return selected
}
