/** Insight's sidebar and conversation More menu rows. */
import { IconCheckOutlineRegular, IconPluginPinwheelOutlineRegular, IconPlusOutlineRegular, MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import css from './EntryMenus.module.css'

export interface EntryMenusInjected {
  readonly region: 'sidebar' | 'conversation'
  readonly hooks: { readonly pluginNavigation: HostObservable<boolean> }
  readonly browsePlugins: () => void
  readonly createPlugin: () => void
}

/**
 * Render Creator in the sidebar and preserve the conversation View menu.
 * @param props - Menu entries, dismissal and navigation callbacks, and localized actions.
 * @returns Menu rows for the selected region.
 */
export function EntryMenus({ entries, onOpen, onDismiss, region, usePluginNavigation, browsePlugins, createPlugin, t }:
  PropsRuntime<'conversation.session.header.views.actions'> & PropsLocale<'insightEntryMenus'> & InjectFace<EntryMenusInjected>) {
  const browsable = usePluginNavigation(present => present)
  const views = region === 'conversation' ? entries : []
  return <>
    {views.map(entry => <MenuItemButton key={entry.id} current={entry.active === true}
      onSelect={() => { onDismiss(); onOpen(entry.id) }}>
      <span className={css.entryName}><span className={css.entryTitle}>{entry.label}</span>
        {entry.active === true && <IconCheckOutlineRegular size={16} className={css.activeMark} />}
      </span>
    </MenuItemButton>)}
    {region === 'conversation' && browsable && <MenuItemButton separatorBefore={views.length > 0}
      icon={<IconPluginPinwheelOutlineRegular size={16} />} onSelect={() => { onDismiss(); browsePlugins() }}>
      {t('install')}
    </MenuItemButton>}
    <MenuItemButton icon={<IconPlusOutlineRegular size={16} />}
      separatorBefore={region === 'conversation' && !browsable && views.length > 0}
      onSelect={() => { onDismiss(); createPlugin() }}>
      {t('create')}
    </MenuItemButton>
  </>
}
