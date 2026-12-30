/** Registers the Insight analytics Remote and existing product callback adapter. */
import type { Context } from '@deepseek-ai/cordis'
import analyticsRemote from '@insight-ai/product-analytics/remote'
export type {} from '@insight-ai/product-analytics/remote'
export type {} from './service.ts'
import { InsightAnalytics, ProductAnalyticsCompatibility } from './service.ts'
import { registerAnalyticsSettings } from './settings.ts'

/** Analytics owns its Remote contribution on the authenticated gateway. */
export const inject = ['remote']

/**
 * Mount analytics services after their Remote descriptors become available.
 * @param ctx - browser plugin lifetime.
 * @returns asynchronous cleanup of the policy stream, services and Remote mount.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(analyticsRemote)
  const services = ctx.inject(['remote.insightAnalytics'], async (child) => {
    await child.plugin(InsightAnalytics)
    await child.plugin(ProductAnalyticsCompatibility)
    child.inject(['slots', 'locale', 'insightAnalytics', 'remote', 'remote.insightAnalytics'], registerAnalyticsSettings)
  })
  try { await services } catch (error) { await services.dispose(); await unmount(); throw error }
  return async () => { await services.dispose(); await unmount() }
}
