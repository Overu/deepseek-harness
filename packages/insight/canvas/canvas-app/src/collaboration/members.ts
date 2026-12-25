import { CollaborationError, decimal } from './protocol'

// Baseline canvasCollaborationMembers (5d657882).
export type QuotaMode = 'UNLIMITED' | 'LIFETIME' | 'WEEKLY' | 'MONTHLY'
export interface MemberQuota {
  quotaMode: QuotaMode
  limitPoints: number | null
  remainingPoints: number | null
  ownerPointsExhausted: boolean
}

/** Only the signed-in collaborator's quota is shown in the toolbar. */
export function readMemberQuota(value: unknown): MemberQuota {
  if (!object(value) || (value.ownerPointsExhausted != null && typeof value.ownerPointsExhausted !== 'boolean')) invalid()
  const { quotaMode, limitPoints, remainingPoints } = value
  const ownerPointsExhausted = value.ownerPointsExhausted === true
  if (quotaMode === 'UNLIMITED') return { quotaMode, ownerPointsExhausted, limitPoints: null, remainingPoints: null }
  if (quotaMode !== 'LIFETIME' && quotaMode !== 'WEEKLY' && quotaMode !== 'MONTHLY') invalid()
  if (typeof limitPoints !== 'number' || !Number.isSafeInteger(limitPoints) || limitPoints < 0 ||
      typeof remainingPoints !== 'number' || !Number.isSafeInteger(remainingPoints) || remainingPoints < 0) invalid()
  return { quotaMode, limitPoints, remainingPoints, ownerPointsExhausted }
}

export interface Collaborator {
  userId: string
  displayName?: string
  avatarUrl?: string | null
  permission: 'EDITOR' | 'VIEWER'
  canExecute: boolean
  canBackup?: boolean
  invitationId: string
  quotaReady: boolean
  status?: 'PENDING' | 'INITIALIZING' | 'ACTIVE' | 'REVOKED'
}
interface InvitationSettings {
  canBackup: boolean
  quotaMode: QuotaMode
  limitPoints: number | null
}
export interface InvitationLink extends InvitationSettings {
  invitationId: string
  inviteUrl: string
  expiresAt: string
  permission: 'EDITOR' | 'VIEWER'
  canExecute: boolean
}
export interface CollaborationMembers {
  currentInvitation(): Promise<InvitationLink>
  invite(input: InvitationSettings & { requestId: string; expectedInvitationId: string }): Promise<InvitationLink>
  list(cursor?: string): Promise<{ items: Collaborator[]; nextCursor: string | null }>
  remove?(userId: string): Promise<void>
  leave?(): Promise<void>
  quota?(userId: string, preview?: { targetQuotaMode: QuotaMode; invitationId: string }): Promise<CollaboratorQuota>
  updateQuota?(member: Collaborator, quotaMode: QuotaMode, limitPoints: number | null, expectedVersion: string): Promise<CollaboratorQuota>
  usage?(subject?: string, cursor?: string): Promise<UsagePage>
  watch(): void
}

export interface CollaboratorQuota extends MemberQuota {
  usedPoints: number
  reservedPoints: number
  version: string
}
export interface UsageRecord {
  record_id: string
  actor_user_id: string | null
  actor_display_name: string
  created_at: string | null
  task_id: string | null
  task_type: string | null
  state: 'RESERVED' | 'SETTLED' | 'REFUNDED' | 'PARTIAL_SETTLED'
  used_points: number
  reserved_points: number
  refunded_points: number
}
export interface UsagePage {
  canvas_id: string
  subject_user_id: string | null
  items: UsageRecord[]
  next_cursor: string | null
}

function invalid(): never {
  throw new CollaborationError('INVALID_PROTOCOL', '协作配置无效，请重新读取')
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function permission(value: unknown) {
  return value === 'EDITOR' || value === 'VIEWER'
}

function readQuota(value: unknown, preview = false): CollaboratorQuota {
  if (!object(value)) invalid()
  let quota: MemberQuota
  if (preview && value.limitPoints === null && value.remainingPoints === null &&
    typeof value.quotaMode === 'string' && ['UNLIMITED', 'LIFETIME', 'WEEKLY', 'MONTHLY'].includes(value.quotaMode) &&
    (value.ownerPointsExhausted === undefined || typeof value.ownerPointsExhausted === 'boolean')) {
    quota = {
      quotaMode: value.quotaMode as QuotaMode,
      limitPoints: null,
      remainingPoints: null,
      ownerPointsExhausted: value.ownerPointsExhausted === true,
    }
  } else quota = readMemberQuota(value)
  if (!Number.isSafeInteger(value.usedPoints) || typeof value.usedPoints !== 'number' || value.usedPoints < 0 ||
      !Number.isSafeInteger(value.reservedPoints) || typeof value.reservedPoints !== 'number' || value.reservedPoints < 0) invalid()
  const rawVersion = value.version
  if (typeof rawVersion !== 'string' && (typeof rawVersion !== 'number' || !Number.isSafeInteger(rawVersion))) invalid()
  return { ...quota, usedPoints: value.usedPoints, reservedPoints: value.reservedPoints, version: decimal(String(rawVersion)) }
}

function invitation(value: unknown, environment: string): InvitationLink {
  if (!object(value) || typeof value.inviteUrl !== 'string' || typeof value.expiresAt !== 'string'
    || !Number.isFinite(Date.parse(value.expiresAt)) || typeof value.canBackup !== 'boolean'
    || typeof value.canExecute !== 'boolean' || !permission(value.permission)
    || typeof value.quotaMode !== 'string' || !['UNLIMITED', 'LIFETIME', 'WEEKLY', 'MONTHLY'].includes(value.quotaMode)) invalid()
  const limit = value.limitPoints
  if (value.quotaMode === 'UNLIMITED' ? limit !== null : typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0) invalid()
  decimal(value.invitationId)
  const fragment = value.inviteUrl.match(/#token=[A-Za-z0-9_.-]{1,256}$/)?.[0]
  if (!fragment) invalid()
  // Always use the account's web site. An iframe has the dsh-app origin.
  const site = environment === 'test' ? 'https://www-test.dynsight.net'
    : environment === 'production' ? 'https://dynsight.insight-aigc.com' : invalid()
  return { ...value, inviteUrl: site + '/canvas-invite' + fragment } as InvitationLink
}

/** Issue and read invitations through the same authenticated gateway as graph reads. */
export function createMembersApi(
  call: (path: string, input: object, method?: 'GET' | 'POST' | 'PATCH' | 'DELETE') => Promise<unknown>,
  environment: () => string,
): Omit<CollaborationMembers, 'watch'> {
  return {
    // Omitting defaultQuotaMode keeps existing links intact and gives the first link zero points.
    currentInvitation: async () => invitation(await call('/invitations/current', {}), environment()),
    invite: async (input) => {
      const { quotaMode, limitPoints, canBackup, expectedInvitationId, requestId } = input
      return invitation(await call('/invitations', {
        quotaMode, limitPoints, canBackup, expectedInvitationId: decimal(expectedInvitationId), requestId,
      }), environment())
    },
    async list(cursor) {
      const page = await call('/collaborators', { ...(cursor ? { cursor: decimal(cursor) } : {}), limit: 20 }, 'GET')
      if (!object(page) || !Array.isArray(page.items) || page.items.length > 20) invalid()
      const items = page.items.map((item: unknown) => {
        if (!object(item) || typeof item.canExecute !== 'boolean' || typeof item.quotaReady !== 'boolean'
          || !permission(item.permission)
          || (item.displayName != null && typeof item.displayName !== 'string')
          || (item.canBackup !== undefined && typeof item.canBackup !== 'boolean')
          || (item.status !== undefined && (typeof item.status !== 'string' || !['PENDING', 'INITIALIZING', 'ACTIVE', 'REVOKED'].includes(item.status)))) invalid()
        decimal(item.userId)
        decimal(item.invitationId)
        return { ...item, userId: item.userId } as Collaborator
      })
      return { items, nextCursor: page.nextCursor == null ? null : decimal(page.nextCursor) }
    },
    async remove(userId) {
      const result = await call(`/collaborators/${decimal(userId)}`, {}, 'DELETE')
      if (!object(result) || result.removed !== true) invalid()
    },
    async leave() {
      const result = await call('/collaborators/me', {}, 'DELETE')
      if (!object(result) || result.left !== true) invalid()
    },
    async quota(userId, preview) {
      const result = readQuota(await call(`/collaborators/${decimal(userId)}/quota`, preview ? {
        targetQuotaMode: preview.targetQuotaMode, invitationId: decimal(preview.invitationId),
      } : {}, 'GET'), !!preview)
      if (preview && result.quotaMode !== preview.targetQuotaMode) invalid()
      return result
    },
    async updateQuota(member, quotaMode, limitPoints, expectedVersion) {
      if (!member.status || member.status === 'REVOKED') invalid()
      if (quotaMode === 'UNLIMITED' ? limitPoints !== null : typeof limitPoints !== 'number' || !Number.isSafeInteger(limitPoints) || limitPoints < 0) invalid()
      return readQuota(await call(`/collaborators/${decimal(member.userId)}/quota`, {
        invitationId: decimal(member.invitationId),
        quotaMode,
        limitPoints,
        expectedVersion: decimal(expectedVersion),
        expectedStatus: member.status,
      }, 'PATCH'))
    },
    async usage(subject, cursor) {
      const page = await call('/usage/points', { ...(subject ? { subjectUserId: decimal(subject) } : {}), ...(cursor ? { cursor: decimal(cursor) } : {}), limit: 20 }, 'GET')
      if (!object(page) || !Array.isArray(page.items) || page.items.length > 20) invalid()
      const canvas_id = decimal(page.canvas_id)
      const subject_user_id = page.subject_user_id === null ? null : decimal(page.subject_user_id)
      const next_cursor = page.next_cursor === null ? null : decimal(page.next_cursor)
      const items = page.items.map((value: unknown): UsageRecord => {
        if (!object(value) || typeof value.actor_display_name !== 'string' ||
          (value.created_at !== null && typeof value.created_at !== 'string') ||
          (value.task_type !== null && typeof value.task_type !== 'string') ||
          typeof value.state !== 'string' || !['RESERVED', 'SETTLED', 'REFUNDED', 'PARTIAL_SETTLED'].includes(value.state) ||
          !['used_points', 'reserved_points', 'refunded_points'].every(key => typeof value[key] === 'number' && Number.isSafeInteger(value[key]) && Number(value[key]) >= 0)) invalid()
        return {
          ...value,
          record_id: decimal(value.record_id),
          actor_user_id: value.actor_user_id === null ? null : decimal(value.actor_user_id),
          task_id: value.task_id === null ? null : decimal(value.task_id) } as UsageRecord
      })
      return { canvas_id, subject_user_id, items, next_cursor }
    },
  }
}
