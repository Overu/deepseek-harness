/** Localized labels for Insight account-menu destinations. */
export const learningCenter = {
  en: 'Learning center',
  zh: '学习中心',
} as const

/** Recovery actions in the Chinese account settings section. */
export const centerCopy = {
  title: '因赛插件中心',
  checking: '正在检查插件中心',
  retry: '手动重试',
  offline: '暂时无法连接插件更新服务，请稍后重试',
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
