/** Insight's sidebar and conversation More menu rows. */
import { IconCheckOutlineRegular, IconPluginPinwheelOutlineRegular, IconPlusOutlineRegular, MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useCallback } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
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
  const openPlugins = useCallback(() => { onDismiss(); browsePlugins() }, [onDismiss, browsePlugins])
  const create = useCallback(() => { onDismiss(); createPlugin() }, [onDismiss, createPlugin])
  return <>
    {views.map(entry => <EntryMenuRow key={entry.id} entry={entry} onOpen={onOpen} onDismiss={onDismiss} />)}
    {region === 'conversation' && browsable && <MenuItemButton separatorBefore={views.length > 0}
      icon={<IconPluginPinwheelOutlineRegular size={16} />} onSelect={openPlugins}>
      {t('install')}
    </MenuItemButton>}
    <MenuItemButton icon={<IconPlusOutlineRegular size={16} />}
      separatorBefore={region === 'conversation' && !browsable && views.length > 0}
      onSelect={create}>
      {t('create')}
    </MenuItemButton>
  </>
}

function EntryMenuRow({ entry, onOpen, onDismiss }: {
  entry: PropsRuntime<'conversation.session.header.views.actions'>['entries'][number]
  onOpen: (id: string) => void
  onDismiss: () => void
}) {
  const select = useCallback(() => { onDismiss(); onOpen(entry.id) }, [entry.id, onDismiss, onOpen])
  return <MenuItemButton current={entry.active === true} onSelect={select}>
    <span className={css.entryName}><span className={css.entryTitle}>{entry.label}</span>
      {entry.active === true && <IconCheckOutlineRegular size={16} className={css.activeMark} />}
    </span>
  </MenuItemButton>
}
