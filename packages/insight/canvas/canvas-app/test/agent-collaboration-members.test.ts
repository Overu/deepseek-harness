import { expect, it, vi } from 'vitest'
import { createMembersApi } from '../src/collaboration/members'

const link = {
  invitationId: '9007199254740993', inviteUrl: '/canvas-invite#token=example',
  expiresAt: '2027-01-01T00:00:00Z', canBackup: true, canExecute: true,
  permission: 'EDITOR', quotaMode: 'LIFETIME', limitPoints: 0,
}

it('requests the server default without rotating existing links or trusting the returned site', async () => {
  const call = vi.fn().mockResolvedValueOnce(link).mockResolvedValueOnce({
    ...link, limitPoints: 21, inviteUrl: 'https://untrusted.invalid/canvas-invite#token=existing',
  })
  const api = createMembersApi(call, () => 'test')
  expect(await api.currentInvitation()).toMatchObject({ limitPoints: 0, inviteUrl: 'https://www-test.dynsight.net/canvas-invite#token=example' })
  expect(await api.currentInvitation()).toMatchObject({ limitPoints: 21, inviteUrl: 'https://www-test.dynsight.net/canvas-invite#token=existing' })
  expect(call.mock.calls).toEqual([['/invitations/current', {}], ['/invitations/current', {}]])
})

it('sends the observed invitation and request identifiers for an explicit update', async () => {
  const call = vi.fn().mockResolvedValue(link)
  const settings = { quotaMode: 'LIFETIME' as const, limitPoints: 0, canBackup: true, expectedInvitationId: link.invitationId, requestId: 'update' }
  await createMembersApi(call, () => 'production').invite(settings)
  expect(call).toHaveBeenCalledWith('/invitations', settings)
})

it.each([{ canBackup: null }, { permission: ['EDITOR'] }, { invitationId: 22 }, { limitPoints: -1 },
  { quotaMode: 'UNLIMITED' }, { inviteUrl: '/canvas-invite#token=example&other=1' }])('rejects malformed invitation fields %j', async (fields) => {
  const api = createMembersApi(async () => ({ ...link, ...fields }), () => 'test')
  await expect(api.currentInvitation()).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
})

it('checks member identifiers and reads further pages with a decimal cursor', async () => {
  const item = { userId: '100', invitationId: link.invitationId, canExecute: true, quotaReady: true, permission: 'EDITOR' }
  const call = vi.fn().mockResolvedValueOnce({ items: [item], nextCursor: '100' }).mockResolvedValueOnce({ items: [{ ...item, userId: 101 }] })
  const api = createMembersApi(call, () => 'test')
  expect(await api.list()).toEqual({ items: [item], nextCursor: '100' })
  await expect(api.list('100')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  expect(call).toHaveBeenLastCalledWith('/collaborators', { cursor: '100', limit: 20 }, 'GET')
})

it('uses the observed member and quota version for changes and rejects malformed results', async () => {
  const member = { userId: '10', invitationId: '8', permission: 'EDITOR' as const, status: 'ACTIVE' as const, canExecute: true, quotaReady: true }
  const quota = { quotaMode: 'LIFETIME', limitPoints: 8, remainingPoints: 4, usedPoints: 2, reservedPoints: 2, version: '15' }
  const call = vi.fn().mockResolvedValueOnce(quota).mockResolvedValueOnce({ ...quota, quotaMode: 'WEEKLY', limitPoints: null, remainingPoints: null }).mockResolvedValueOnce(quota).mockResolvedValueOnce({ removed: true }).mockResolvedValueOnce({ removed: false })
  const api = createMembersApi(call, () => 'test')
  expect(await api.quota!('10')).toMatchObject({ version: '15', usedPoints: 2 })
  await api.quota!('10', { targetQuotaMode: 'WEEKLY', invitationId: '8' })
  expect(call).toHaveBeenNthCalledWith(2, '/collaborators/10/quota', { targetQuotaMode: 'WEEKLY', invitationId: '8' }, 'GET')
  await api.updateQuota!(member, 'LIFETIME', 8, '15')
  expect(call).toHaveBeenNthCalledWith(3, '/collaborators/10/quota', { invitationId: '8', quotaMode: 'LIFETIME', limitPoints: 8, expectedVersion: '15', expectedStatus: 'ACTIVE' }, 'PATCH')
  await api.remove!('10')
  expect(call).toHaveBeenNthCalledWith(4, '/collaborators/10', {}, 'DELETE')
  await expect(api.remove!('10')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  await expect(api.updateQuota!({ ...member, status: 'REVOKED' }, 'LIFETIME', 8, '15')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
})

it('does not accept a quota preview from another period or an unsafe numeric version', async () => {
  const value = { quotaMode: 'LIFETIME', limitPoints: 8, remainingPoints: 4, usedPoints: 2, reservedPoints: 2, version: '15' }
  const api = createMembersApi(vi.fn().mockResolvedValueOnce(value).mockResolvedValueOnce({ ...value, version: 9007199254740992 }), () => 'test')
  await expect(api.quota!('10', { targetQuotaMode: 'WEEKLY', invitationId: '8' })).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  await expect(api.quota!('10')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
})

it('reads point usage with exact canvas, subject, record and cursor identifiers', async () => {
  const row = { record_id: '9007199254740993', actor_user_id: '10', actor_display_name: 'A', created_at: null, task_id: '30', task_type: 'CANVAS_EXTERNAL',
    state: 'SETTLED', used_points: 2, reserved_points: 0, refunded_points: 0 }
  const page = { canvas_id: '7', subject_user_id: '10', items: [row], next_cursor: null }
  const call = vi.fn().mockResolvedValueOnce(page).mockResolvedValueOnce({ ...page, items: [{ ...row, used_points: -1 }] })
  const api = createMembersApi(call, () => 'test')
  expect(await api.usage!('10', '20')).toEqual(page)
  expect(call).toHaveBeenCalledWith('/usage/points', { subjectUserId: '10', cursor: '20', limit: 20 }, 'GET')
  await expect(api.usage!('10')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
})
