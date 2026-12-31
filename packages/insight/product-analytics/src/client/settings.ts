/** Register the account analytics preference in General settings. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { AnalyticsPreference } from './preference.ts'
import { PreferenceRow, type PreferenceInjected } from './PreferenceRow.tsx'
import { en, zh, ja, es, fr, de, ru, pt } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** User analytics collection preference. */
    'insight.analyticsPreference': keyof typeof en
  }
}

/** Register the settings row while the UI services are present.
 * @param ctx - browser context.
 */
export function registerAnalyticsSettings(ctx: Context): void {
  const locale = 'insight.analyticsPreference'
  const preference = new AnalyticsPreference(
    () => ctx.remote.insightAnalytics.getPreference(),
    enabled => ctx.remote.insightAnalytics.setPreference(enabled),
  )
  ctx.effect(() => ctx.locale.register(locale, { en, zh, ja, es, fr, de, ru, pt }))
  ctx.effect(() => ctx.insightAnalytics.onPolicyFrame((available) => {
    if (available) void preference.refresh()
    else preference.unavailable()
  }))
  ctx.effect(() => () => { preference.dispose() })
  const face = (): PreferenceInjected => ({
    hooks: { preference: preference.state },
    setEnabled: enabled => preference.setEnabled(enabled),
    refresh: () => preference.refresh(),
  })
  ctx.slots.inject('settings.general.group.data.item', () => {
    void preference.refresh()
    return ctx.slots.register({ name: 'settings.general.group.data.item', id: 'insight-analytics-preference',
      order: 94, locale, inject: face }, PreferenceRow)
  })
}
