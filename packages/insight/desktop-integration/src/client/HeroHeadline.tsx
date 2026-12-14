/** Insight welcome content for the generic conversation headline slot. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { HERO_NS } from './locales.ts'

/** Render the localized product title with no preview badge. */
export function InsightHeroHeadline({ t }: PropsLocale<typeof HERO_NS>) {
  return <span>{t('headline')}</span>
}
