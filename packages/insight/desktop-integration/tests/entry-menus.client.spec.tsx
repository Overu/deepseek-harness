// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { EntryMenus } from '../src/client/EntryMenus.tsx'
import { registerEntryMenus } from '../src/client/entry-menus.ts'
import { zh } from '../src/client/entry-menu-locales.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())); cleanup() })

it('registers sidebar and conversation actions while services exist, and removes them on teardown', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: {
    'sidebar.panellist.actions': { kind: 'list', scope: 'root' },
    'conversation.session.header.views.actions': { kind: 'list', scope: 'root' },
    'sidebar.right.tab.guide.actions': { kind: 'list', scope: 'root' },
  } } as never, () => null)
  const startSession = vi.fn(), openList = vi.fn()
  const services = ctx.plugin({ inject: [], apply(scope: Context) {
    scope.provide('locale', { register: () => () => {}, bind: () => (key: keyof typeof zh) => zh[key] } as never)
    scope.provide('uiWorkspace', { startSession } as never)
  } })
  await services.await()
  const plugin = ctx.plugin({ inject: ['slots'], apply: registerEntryMenus })
  await plugin.await()
  const navigation = ctx.plugin({ inject: [], apply(scope: Context) {
    scope.provide('pluginNavigation', { openList } as never)
  } })
  await navigation.await()
  const sidebar = slots.entries('sidebar.panellist.actions')[0]!
  const conversation = slots.entries('conversation.session.header.views.actions')[0]!
  expect(sidebar.options.id).toBe('insight-entry-menus')
  expect(conversation.options.id).toBe('insight-entry-menus')
  expect(slots.entries('sidebar.right.tab.guide.actions')).toEqual([])
  const sidebarActions = sidebar.inject!() as { createPlugin: () => void }
  const conversationActions = conversation.inject!() as {
    createPlugin: () => void
    browsePlugins: () => void
    hooks: { pluginNavigation: { getSnapshot: () => boolean } }
  }
  expect(conversationActions.hooks.pluginNavigation.getSnapshot()).toBe(true)
  sidebarActions.createPlugin()
  expect(startSession).toHaveBeenLastCalledWith(undefined, {
    agentPreset: 'cordis', prompt: '创建一个带左侧栏入口的 DSH 插件。', whenDraftExists: 'append',
  })
  conversationActions.createPlugin()
  expect(startSession).toHaveBeenLastCalledWith(undefined, {
    agentPreset: 'cordis', prompt: '创建一个 DSH 会话视图插件。', whenDraftExists: 'append',
  })
  conversationActions.browsePlugins()
  expect(openList).toHaveBeenCalledOnce()
  const track = vi.fn()
  ctx.provide('productAnalytics', { track } as never)
  sidebarActions.createPlugin()
  conversationActions.createPlugin()
  conversationActions.browsePlugins()
  expect(track.mock.calls).toEqual([
    ['more_menu_item_click', { region: 'sidebar', action: 'create_plugin' }],
    ['more_menu_item_click', { region: 'conversation', action: 'create_plugin' }],
    ['more_menu_item_click', { region: 'conversation', action: 'browse_plugins' }],
  ])
  const [firstCreate, secondCreate] = startSession.mock.invocationCallOrder.slice(2)
  const secondBrowse = openList.mock.invocationCallOrder[1]
  if (firstCreate === undefined || secondCreate === undefined || secondBrowse === undefined) throw new Error('Missing menu action')
  expect(track.mock.invocationCallOrder[0]).toBeLessThan(firstCreate)
  expect(track.mock.invocationCallOrder[1]).toBeLessThan(secondCreate)
  expect(track.mock.invocationCallOrder[2]).toBeLessThan(secondBrowse)
  await navigation.dispose()
  expect(conversationActions.hooks.pluginNavigation.getSnapshot()).toBe(false)
  await services.dispose()
  expect(slots.entries('sidebar.panellist.actions')).toEqual([])
  expect(slots.entries('conversation.session.header.views.actions')).toEqual([])
  await plugin.dispose()
  expect(slots.entries('sidebar.panellist.actions')).toEqual([])
  expect(slots.entries('conversation.session.header.views.actions')).toEqual([])
})

it('shows only Creator in the sidebar and retains folded Views and plugin actions in conversation', () => {
  const onDismiss = vi.fn(), onOpen = vi.fn(), browsePlugins = vi.fn(), createPlugin = vi.fn()
  const props = {
    entries: [{ id: 'notes', label: 'Notes', pinned: true, active: true }],
    onDismiss, onOpen, browsePlugins, createPlugin,
    usePluginNavigation: <T,>(select: (present: boolean) => T) => select(true),
    t: (key: keyof typeof zh) => zh[key],
  } as ComponentProps<typeof EntryMenus>
  const view = render(<div role="menu"><EntryMenus {...props} region="sidebar" /></div>)
  const menu = () => within(view.getByRole('menu'))
  expect(menu().getAllByRole('menuitem').map(row => row.textContent)).toEqual(['创建你的插件'])
  fireEvent.click(menu().getByRole('menuitem', { name: '创建你的插件' }))
  view.rerender(<div role="menu"><EntryMenus {...props} region="conversation" /></div>)
  expect(menu().getAllByRole('menuitem').map(row => row.textContent)).toEqual(['Notes', '浏览更多插件', '创建你的插件'])
  expect(menu().getByRole('menuitem', { name: 'Notes' }).getAttribute('aria-current')).toBe('page')
  fireEvent.click(menu().getByRole('menuitem', { name: 'Notes' }))
  fireEvent.click(menu().getByRole('menuitem', { name: '浏览更多插件' }))
  expect(onOpen).toHaveBeenCalledWith('notes')
  expect(browsePlugins).toHaveBeenCalledOnce()
  expect(createPlugin).toHaveBeenCalledOnce()
  expect(onDismiss).toHaveBeenCalledTimes(3)
  view.rerender(<div role="menu"><EntryMenus {...props} region="conversation" usePluginNavigation={select => select(false)} /></div>)
  expect(menu().queryByRole('menuitem', { name: '浏览更多插件' })).toBeNull()
})
