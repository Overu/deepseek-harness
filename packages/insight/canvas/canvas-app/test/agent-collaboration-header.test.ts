// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { CollaborationView, CollaborationViewState } from '../src/collaboration/view'

vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  PopoverTrigger: ({ children }: { children: ReactNode }) => children,
  PopoverContent: ({ children, ...props }: { children: ReactNode; 'aria-label': string }) => createElement('div', { 'aria-label': props['aria-label'] }, children),
}))
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => children,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DropdownMenuItem: ({ children, onSelect, disabled }: { children: ReactNode; onSelect?: () => void; disabled?: boolean }) =>
    createElement('button', { onClick: onSelect, disabled }, children),
  DropdownMenuLabel: ({ children }: { children: ReactNode }) => createElement('span', null, children),
  DropdownMenuSeparator: () => createElement('hr'),
}))
vi.mock('../legacy/src/components/ui/dialog', () => ({
  Dialog: ({ children, open }: { children: ReactNode; open: boolean }) => open ? children : null,
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', { role: 'dialog' }, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
}))
import { NativeCollaborationControls } from '../src/collaboration/NativeCollaborationControls'

it('shows baseline connection, synchronization and member states with owner management', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  let state: CollaborationViewState = {
    status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true, canDraft: false, hasDraft: false, conflict: false,
    people: { status: 'AVAILABLE', userCount: 2, nextCursor: null, items: [
      { userId: '1', displayName: '本人', avatarUrl: null, connectionCount: 1 },
      { userId: '2', displayName: '同事', avatarUrl: null, connectionCount: 1 },
    ] }, occupancy: new Map(), canEdit: true, saving: false, locked: false,
  }
  const listeners = new Set<() => void>()
  const update = (next: Partial<CollaborationViewState>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()) }
  const retry = vi.fn(async () => {})
  const view: CollaborationView = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener); return () => listeners.delete(listener)
    },
    backup: { current: vi.fn(), prepare: vi.fn(), resolve: vi.fn(), dismiss: vi.fn() },
    select: vi.fn(), change: vi.fn(), save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry, quota: vi.fn() }
  const manage = vi.fn()
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  const button = (name: string) => [...container.querySelectorAll('button')].find(item => item.textContent === name)!
  try {
    await act(async () => root.render(createElement(NativeCollaborationControls, { collaboration: view, onManage: manage })))
    expect(container.querySelector('button[aria-label="查看协作者：2 人在线，已同步"]')).not.toBeNull()
    expect(container.textContent).toContain('本人（我）')
    expect(container.textContent).toContain('同事')
    await act(async () => button('邀请协作者').click())
    expect(manage).toHaveBeenCalledWith('invite')
    expect(button('画布备份')).toBeUndefined()
    await act(async () => update({ isOwner: false, backupPermitted: true, backupAvailable: false }))
    expect(button('画布备份').querySelector('svg')).not.toBeNull()
    await act(async () => button('画布备份').click())
    expect(manage).toHaveBeenLastCalledWith('backup')
    await act(async () => update({ backupPermitted: false }))
    expect(button('画布备份').querySelector('svg')).toBeNull()
    await act(async () => update({ synchronized: false }))
    expect(container.textContent).toContain('同步中…')
    await act(async () => update({ people: { status: 'UNAVAILABLE', userCount: null, items: [], nextCursor: null } }))
    expect(container.querySelector('button[aria-label="查看协作者：在线成员暂不可用，同步中…"]')).not.toBeNull()
    expect(container.textContent).not.toContain('0 人在线')
    await act(async () => update({ connected: false, status: 'offline', message: '网络连接中断' }))
    expect(container.querySelector('button[aria-label="查看协作者：正在恢复连接，连接中"]')).not.toBeNull()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('网络连接中断')
    await act(async () => button('重试连接').click())
    expect(retry).toHaveBeenCalledOnce()
    retry.mockRejectedValueOnce({ message: '重连失败，请稍后重试' })
    await act(async () => button('重试连接').click())
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('重连失败')
    await act(async () => root.render(createElement(NativeCollaborationControls, { collaboration: view })))
    expect(container.textContent).not.toContain('成员管理')
    expect(container.textContent).not.toContain('邀请协作者')
    await act(async () => update({ connected: true, status: 'ready', selectedId: 'n', hasDraft: true, draft: '恢复内容' }))
    await act(async () => button('获取编辑权限并保存草稿').click())
    expect(view.select).toHaveBeenCalledWith('n')
    expect(view.save).toHaveBeenCalledWith('n', '恢复内容')
    await act(async () => update({ conflict: true, canEdit: false }))
    expect(container.textContent).not.toContain('保存草稿')
    expect(container.textContent).toContain('复制草稿')
    await act(async () => button('放弃草稿').click())
    expect(view.discard).toHaveBeenCalledWith('n')
  } finally { await act(async () => root.unmount()); container.remove() }
})

it('switches the owner header when the last collaborator leaves and preserves draft recovery', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  let state: CollaborationViewState = {
    status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
    collaborationActive: true, canDraft: false, hasDraft: true, selectedId: 'n', draft: '恢复内容', conflict: false,
    people: { status: 'AVAILABLE', userCount: 1, nextCursor: null, items: [] },
    occupancy: new Map(), canEdit: true, saving: false, locked: false,
  }
  const listeners = new Set<() => void>()
  const update = (next: Partial<CollaborationViewState>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()) }
  const view: CollaborationView = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener); return () => listeners.delete(listener)
    },
    select: vi.fn(), change: vi.fn(), save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn() }
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  const manage = vi.fn()
  try {
    await act(async () => root.render(createElement(NativeCollaborationControls, { collaboration: view, onManage: manage })))
    expect(container.querySelector('button[aria-label^="查看协作者"]')).not.toBeNull()
    expect(container.textContent).toContain('赛点使用明细')
    await act(async () => update({ collaborationActive: false }))
    expect(container.querySelector('button[aria-label^="查看协作者"]')).toBeNull()
    expect(container.textContent).not.toContain('赛点使用明细')
    expect(container.textContent).toContain('邀请协作者')
    expect(container.textContent).toContain('放弃草稿')
    await act(async () => update({ collaborationActive: true }))
    expect(container.querySelector('button[aria-label^="查看协作者"]')).not.toBeNull()
    await act(async () => update({ collaborationActive: false, isOwner: false }))
    expect(container.querySelector('button[aria-label^="查看协作者"]')).not.toBeNull()
    await act(async () => update({ collaborationActive: undefined, isOwner: true }))
    expect(container.querySelector('button[aria-label^="查看协作者"]')).not.toBeNull()
  } finally { await act(async () => root.unmount()); container.remove() }
})

it('requires explicit confirmation before taking over another editing session', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  let state: CollaborationViewState = { status: 'ready', connected: true, synchronized: true, actorUserId: '1', isOwner: true,
    canDraft: false, hasDraft: false, conflict: false, people: { status: 'UNAVAILABLE', userCount: null, items: [], nextCursor: null },
    occupancy: new Map(), canEdit: false, saving: false, locked: false, takeoverAvailable: true }
  const listeners = new Set<() => void>()
  const takeOver = vi.fn(async () => {})
  const view: CollaborationView = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener); return () => listeners.delete(listener)
    },
    select: vi.fn(), change: vi.fn(), save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn(), takeOver }
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  const button = (name: string) => [...container.querySelectorAll('button')].find(item => item.textContent === name)!
  try {
    await act(async () => root.render(createElement(NativeCollaborationControls, { collaboration: view })))
    await act(async () => button('在此页面继续编辑').click())
    expect(container.textContent).toContain('其他端的编辑会话将失效')
    expect(takeOver).not.toHaveBeenCalled()
    await act(async () => button('取消').click())
    expect(takeOver).not.toHaveBeenCalled()
    await act(async () => button('在此页面继续编辑').click())
    await act(async () => { state = { ...state, takeoverAvailable: false }; listeners.forEach(listener => listener()) })
    expect(button('确认继续编辑').disabled).toBe(true)
    await act(async () => { state = { ...state, takeoverAvailable: true }; listeners.forEach(listener => listener()) })
    await act(async () => button('确认继续编辑').click())
    expect(takeOver).toHaveBeenCalledOnce()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  } finally { await act(async () => root.unmount()); container.remove() }
})
