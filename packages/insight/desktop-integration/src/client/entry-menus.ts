/** Register Insight's More menu actions. */
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { EntryMenus, type EntryMenusInjected } from './EntryMenus.tsx'
import { en, zh, ja, es, fr, de, ru, pt } from './entry-menu-locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { insightEntryMenus: keyof typeof en }
}

/**
 * Register menu actions while their services and slot declarations exist.
 * @param ctx - Root client context owning the registrations.
 */
export function registerEntryMenus(ctx: Context): void {
  ctx.inject(['locale', 'uiWorkspace'], (scope) => {
    const locale = scope.get('locale') as {
      register: (namespace: string, dictionaries: Record<string, Record<keyof typeof en, string>>) => () => void
      bind: (namespace: string) => (key: keyof typeof en) => string
    }
    const workspace = scope.get('uiWorkspace') as {
      startSession: (target: undefined, options: { agentPreset: string; prompt: string; whenDraftExists: 'append' }) => void
    }
    scope.effect(() => locale.register('insightEntryMenus', { en, zh, ja, es, fr, de, ru, pt }))
    const t = locale.bind('insightEntryMenus')
    const pluginNavigation = createSnapshotStore(false)
    scope.inject(['pluginNavigation'], (navigationScope) => {
      navigationScope.effect(() => {
        pluginNavigation.set(true)
        return () => { pluginNavigation.set(false) }
      })
    })
    const injected = (region: EntryMenusInjected['region']): EntryMenusInjected => ({
      region, hooks: { pluginNavigation },
      browsePlugins: () => {
        scope.get('productAnalytics')?.track('more_menu_item_click', { region, action: 'browse_plugins' })
        const navigation = scope.get('pluginNavigation') as { openList: () => void } | undefined
        navigation?.openList()
      },
      createPlugin: () => {
        scope.get('productAnalytics')?.track('more_menu_item_click', { region, action: 'create_plugin' })
        workspace.startSession(undefined, {
          agentPreset: 'cordis', prompt: t(`createPrompt.${region}`), whenDraftExists: 'append',
        })
      },
    })
    scope.slots.inject('sidebar.panellist.actions', () => scope.slots.register({
      name: 'sidebar.panellist.actions', id: 'insight-entry-menus', locale: 'insightEntryMenus',
      inject: () => injected('sidebar'),
    }, EntryMenus))
    scope.slots.inject('conversation.session.header.views.actions', () => scope.slots.register({
      name: 'conversation.session.header.views.actions', id: 'insight-entry-menus', locale: 'insightEntryMenus',
      inject: () => injected('conversation'),
    }, EntryMenus))
  })
}
