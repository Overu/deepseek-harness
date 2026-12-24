/** Localized labels for Insight account-menu destinations. */
export const learningCenter = {
  en: 'Learning center',
  zh: '学习中心',
} as const

/** Composer hint for a model the signed-in account may no longer use. */
export const deniedModel = {
  en: 'You no longer have access to this model. Choose another model to continue.',
  zh: '当前模型已无使用权限，请重新选择模型',
} as const

/** Locale namespace for the product-owned conversation welcome. */
export const HERO_NS = 'insight.hero'

/** Insight's welcome text; other supported languages retain their existing titles. */
export const heroDictionaries = {
  zh: { headline: '以专业为引擎，让团队与 AI 共成长' },
  en: { headline: 'Into the Unknown' },
  ja: { headline: '未知への挑戦' },
  es: { headline: 'Hacia lo desconocido' },
  fr: { headline: "Dans l'inconnu" },
  de: { headline: 'Ins Unbekannte' },
  ru: { headline: 'В неизвестность' },
  pt: { headline: 'Para o desconhecido' },
} as const

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Product-owned blank-session welcome. */
    'insight.hero': 'headline'
  }
}
