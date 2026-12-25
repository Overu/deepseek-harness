// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { CollaborationMembers, InvitationLink } from '../src/collaboration/members'

const fixtures = vi.hoisted(() => ({ refreshBalance: vi.fn(async () => null) }))

vi.mock('../legacy/src/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => children,
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', { role: 'dialog' }, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
}))
vi.mock('../legacy/src/store/pointStore', () => ({
  usePointStore: (selector: (state: object) => unknown) => selector({
    point: 100, pointLoading: false, pointError: null, lastSuccessAt: 1,
    actions: { refreshUserPoint: fixtures.refreshBalance },
  }),
}))

import { InvitationPanel, MembersPanel, UsagePanel } from '../src/collaboration/members-panel'

const invitation: InvitationLink = {
  invitationId: '8', inviteUrl: 'https://www-test.dynsight.net/canvas-invite#token=test',
  expiresAt: '2099-01-01T00:00:00.000Z', permission: 'EDITOR', canExecute: true,
  canBackup: false, quotaMode: 'LIFETIME', limitPoints: 0,
}
const members = (): CollaborationMembers => ({
  currentInvitation: vi.fn(async () => invitation), invite: vi.fn(async input => ({ ...invitation, ...input })),
  list: vi.fn(async cursor => cursor
    ? { items: [{ userId: '11', invitationId: '8', permission: 'EDITOR', canExecute: true, quotaReady: true, displayName: 'Second' }], nextCursor: null }
    : { items: [{ userId: '10', invitationId: '8', permission: 'EDITOR', canExecute: true, quotaReady: true, displayName: 'First' }], nextCursor: '10' }),
  watch: vi.fn(),
})
const findButton = (root: HTMLElement, name: string) => [...root.querySelectorAll('button')].find(button => button.textContent === name)!
afterEach(() => { document.body.innerHTML = '' })

it('reads the owner invitation, shows its original zero quota and saves explicit quota changes', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const api = members()
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(InvitationPanel, { members: api, onClose: () => {} })))
    expect(api.currentInvitation).toHaveBeenCalledOnce()
    expect(api.watch).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('固定累计额度 · 0 赛点')
    expect(container.textContent).toContain('成员不能备份画布')
    expect(container.querySelector('input[aria-label="邀请链接"]')?.getAttribute('value')).toBe(invitation.inviteUrl)
    expect(api.invite).not.toHaveBeenCalled()
    await act(async () => findButton(container, '设置赛点限额').click())
    const amount = container.querySelector('input[aria-label="赛点上限"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amount, '5')
      amount.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => findButton(container, '保存并更新链接').click())
    expect(api.invite).toHaveBeenCalledWith(expect.objectContaining({
      quotaMode: 'LIFETIME', limitPoints: 5, canBackup: false, expectedInvitationId: '8',
    }))
    expect(api.watch).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain('固定累计额度 · 5 赛点')
  } finally { await act(async () => root.unmount()); container.remove() }
})

it('preserves the invitation after a failed save and prevents exceeding the available balance', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const api = members()
  vi.mocked(api.invite).mockRejectedValue(new Error('保存失败'))
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(InvitationPanel, { members: api, onClose: () => {} })))
    await act(async () => findButton(container, '设置赛点限额').click())
    const amount = container.querySelector('input[aria-label="赛点上限"]')!
    const change = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amount, value)
      amount.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await change('101')
    expect(findButton(container, '保存并更新链接').disabled).toBe(true)
    expect(container.textContent).toContain('额度不能超过拥有者当前可用赛点')
    await change('5')
    await act(async () => findButton(container, '保存并更新链接').click())
    expect(container.textContent).toContain('保存失败')
    expect((amount as HTMLInputElement).value).toBe('5')
    await act(async () => findButton(container, '保存并更新链接').click())
    expect(vi.mocked(api.invite).mock.calls[0][0].requestId).toBe(vi.mocked(api.invite).mock.calls[1][0].requestId)
    await act(async () => findButton(container, '取消').click())
    expect(container.textContent).toContain('放弃尚未生效的修改')
    await act(async () => findButton(container, '放弃修改').click())
    expect(container.textContent).toContain('固定累计额度 · 0 赛点')
  } finally { await act(async () => root.unmount()); container.remove() }
})

it('reads and paginates the collaborator list without changing permissions', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const api = members()
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(MembersPanel, { members: api, onClose: () => {} })))
    expect(container.textContent).toContain('First')
    expect(container.textContent).toContain('可编辑')
    await act(async () => findButton(container, '加载更多').click())
    expect(api.list).toHaveBeenLastCalledWith('10')
    expect(container.textContent).toContain('Second')
    expect(api.invite).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); container.remove() }
})

it('requires confirmation to remove a member and preserves the list after failure', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const api = members()
  const member = { userId: '10', invitationId: '8', permission: 'EDITOR' as const, status: 'ACTIVE' as const, canExecute: true, quotaReady: true, displayName: 'First' }
  vi.mocked(api.list).mockResolvedValue({ items: [member], nextCursor: null })
  api.remove = vi.fn().mockRejectedValueOnce(new Error('请核对成员状态')).mockResolvedValueOnce(undefined)
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(MembersPanel, { members: api, onClose: () => {} })))
    await act(async () => findButton(container, '移出').click())
    expect(container.textContent).toContain('历史消耗记录会保留')
    expect(api.remove).not.toHaveBeenCalled()
    await act(async () => findButton(container, '取消').click())
    expect(api.remove).not.toHaveBeenCalled()
    await act(async () => findButton(container, '移出').click())
    await act(async () => findButton(container, '确认移出').click())
    expect(container.textContent).toContain('请核对成员状态')
    expect(api.remove).toHaveBeenCalledWith('10')
    await act(async () => findButton(container, '取消').click())
    expect(container.textContent).toContain('First')
  } finally { await act(async () => root.unmount()); container.remove() }
})

it('checks member quota consumption and submits against its observed version', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const api = members()
  const member = { userId: '10', invitationId: '8', permission: 'EDITOR' as const, status: 'ACTIVE' as const, canExecute: true, quotaReady: true, displayName: 'First' }
  const quota = { quotaMode: 'LIFETIME' as const, limitPoints: 8, remainingPoints: 4, usedPoints: 2, reservedPoints: 2, ownerPointsExhausted: false, version: '15' }
  vi.mocked(api.list).mockResolvedValue({ items: [member], nextCursor: null })
  api.quota = vi.fn(async () => quota)
  api.updateQuota = vi.fn(async () => quota)
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(MembersPanel, { members: api, onClose: () => {} })))
    await act(async () => findButton(container, '设置成员额度').click())
    expect(container.textContent).toContain('已使用 2 · 已预占 2')
    const input = container.querySelector('input[aria-label="赛点上限"]')!
    const change = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await change('3')
    expect(findButton(container, '保存').disabled).toBe(true)
    expect(container.textContent).toContain('不能低于已用与预占之和')
    await change('6')
    await act(async () => findButton(container, '保存').click())
    expect(api.updateQuota).toHaveBeenCalledWith(member, 'LIFETIME', 6, '15')
  } finally { await act(async () => root.unmount()); container.remove() }
})

it('shows point usage and loads the next page without repeating records', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const api = members()
  const row = { record_id: '1', actor_user_id: '10', actor_display_name: 'First', created_at: null, task_id: '30', task_type: 'CANVAS_EXTERNAL',
    state: 'SETTLED' as const, used_points: 2, reserved_points: 0, refunded_points: 0 }
  api.usage = vi.fn(async (_subject, cursor) => ({ canvas_id: '7', subject_user_id: '10', items: cursor ? [row, { ...row, record_id: '2' }] : [row], next_cursor: cursor ? null : '5' }))
  const subject = { userId: '10', invitationId: '8', permission: 'EDITOR' as const, status: 'ACTIVE' as const, canExecute: true, quotaReady: true, displayName: 'First' }
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(UsagePanel, { usage: api.usage!, subject, onClose: () => {} })))
    expect(api.usage).toHaveBeenCalledWith('10', undefined)
    expect(container.textContent).toContain('画布工具')
    expect(container.textContent).toContain('已结算')
    await act(async () => findButton(container, '加载更多').click())
    expect(api.usage).toHaveBeenLastCalledWith('10', '5')
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2)
  } finally { await act(async () => root.unmount()); container.remove() }
})
