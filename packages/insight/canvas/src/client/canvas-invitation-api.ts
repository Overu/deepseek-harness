import { parseCanvasId, type CanvasId } from '../shared/protocol.ts'

export type InvitationLink = { token: string; environment: 'production' | 'test' }
export type InvitationErrorCode = 'invalid' | 'account' | 'environment' | 'unavailable' | 'unknown'

/** An invitation failure safe to display without disclosing its token. */
export class InvitationError extends /* plain-error: The error is consumed only by the invitation UI. */ Error {
  constructor(public readonly code: InvitationErrorCode) {
    super(code)
    this.name = 'InvitationError'
  }
}

export interface InvitationPreview {
  canvasId: CanvasId
  canvasName: string
  inviterDisplayName?: string
  relationship: 'PENDING' | 'OWNER' | 'MEMBER' | 'DECLINED'
  quotaReady?: boolean
  expiresAt: string
  permission: 'EDITOR' | 'VIEWER'
  canExecute: boolean
  canBackup: boolean
  accept(signal: AbortSignal): Promise<CanvasId>
  decline(signal: AbortSignal): Promise<void>
}

type Identity = { userId: string; environment: 'production' | 'test' }
const prefix = '/desktop-canvas/api/legacy'
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

async function identity(signal: AbortSignal): Promise<Identity> {
  let response: Response
  try { response = await fetch(prefix + '/identity', { credentials: 'same-origin', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) }) }
  catch { throw new InvitationError('account') }
  if (!response.ok) throw new InvitationError('account')
  let value: unknown
  try { value = await response.json() } catch { throw new InvitationError('account') }
  if (!object(value) || typeof value.userId !== 'string' || !/^[1-9][0-9]*$/u.test(value.userId) ||
    (value.environment !== 'production' && value.environment !== 'test')) throw new InvitationError('account')
  return { userId: value.userId, environment: value.environment }
}

async function ensureIdentity(original: Identity, signal: AbortSignal, committed = false): Promise<void> {
  let current: Identity
  try { current = await identity(signal) }
  catch { throw new InvitationError(committed ? 'unknown' : 'account') }
  if (current.userId !== original.userId || current.environment !== original.environment)
    throw new InvitationError(committed ? 'unknown' : 'account')
}

async function call(action: 'preview' | 'accept' | 'decline', link: InvitationLink,
  actor: Identity, signal: AbortSignal, identityChecked = false): Promise<unknown> {
  const mutation = action !== 'preview'
  if (!identityChecked) await ensureIdentity(actor, signal)
  let response: Response
  try {
    response = await fetch(prefix + '/game-ai-editor-center/api/v2/canvas-invitations/' + action, {
      method: 'POST', credentials: 'same-origin', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      headers: { 'content-type': 'application/json', 'x-canvas-actor': actor.userId, 'x-canvas-environment': actor.environment },
      body: JSON.stringify({ token: link.token }),
    })
  } catch { throw new InvitationError(mutation ? 'unknown' : 'unavailable') }
  let envelope: unknown
  try { envelope = await response.json() }
  catch { throw new InvitationError(mutation ? 'unknown' : 'unavailable') }
  if (!object(envelope)) throw new InvitationError(mutation ? 'unknown' : 'unavailable')
  const code = String(envelope.code ?? '')
  if (code === 'INVITATION_INVALID') throw new InvitationError('invalid')
  if (response.status === 401 || response.status === 403) throw new InvitationError('account')
  if (!response.ok || !['OK', 'SUCCESS', '0', '200'].includes(code))
    throw new InvitationError(mutation && (response.status >= 500 || response.ok) ? 'unknown' : 'unavailable')
  await ensureIdentity(actor, signal, mutation)
  return 'data' in envelope ? envelope.data : envelope.body
}

/** Preview a link under the current desktop account before asking the user to join.
 * @param link - A validated invitation and its source environment.
 * @param signal - Cancels outstanding requests when the originating view closes.
 * @returns Display information and account-bound actions for this invitation.
 */
export async function previewInvitation(link: InvitationLink, signal: AbortSignal): Promise<InvitationPreview> {
  if (!/^[A-Za-z0-9_.-]{1,256}$/u.test(link.token)) throw new InvitationError('invalid')
  const actor = await identity(signal)
  if (actor.environment !== link.environment) throw new InvitationError('environment')
  const data = await call('preview', link, actor, signal, true)
  if (!object(data)) throw new InvitationError('unavailable')
  const canvasId = parseCanvasId(data.canvasId)
  const relationship = data.relationship
  if (!canvasId || typeof data.canvasName !== 'string' ||
    (data.inviterDisplayName != null && typeof data.inviterDisplayName !== 'string') ||
    (relationship !== 'PENDING' && relationship !== 'OWNER' && relationship !== 'MEMBER' && relationship !== 'DECLINED') ||
    (data.quotaReady !== undefined && typeof data.quotaReady !== 'boolean') ||
    typeof data.expiresAt !== 'string' || !Number.isFinite(Date.parse(data.expiresAt)) ||
    (data.permission !== 'EDITOR' && data.permission !== 'VIEWER') ||
    typeof data.canExecute !== 'boolean' || typeof data.canBackup !== 'boolean') throw new InvitationError('unavailable')
  const { canvasName, quotaReady, expiresAt, permission, canExecute, canBackup } = data
  const inviterDisplayName = data.inviterDisplayName ?? undefined
  let busy = false
  let outcomeUnknown = false
  const respond = async (action: 'accept' | 'decline', responseSignal: AbortSignal): Promise<void> => {
    if (busy || outcomeUnknown) throw new InvitationError('unknown')
    busy = true
    try {
      const result = await call(action, link, actor, responseSignal)
      if (action === 'accept' && (!object(result) || parseCanvasId(result.canvasId) !== canvasId)) {
        outcomeUnknown = true
        throw new InvitationError('unknown')
      }
      if (action === 'decline' && (!object(result) || result.declined !== true)) {
        outcomeUnknown = true
        throw new InvitationError('unknown')
      }
    } catch (error) {
      if (error instanceof InvitationError && error.code === 'unknown') outcomeUnknown = true
      throw error
    } finally { busy = false }
  }
  return {
    canvasId, canvasName, inviterDisplayName, relationship, quotaReady, expiresAt, permission, canExecute, canBackup,
    async accept(responseSignal) {
      if (relationship === 'OWNER' || (relationship === 'MEMBER' && quotaReady !== false)) {
        await ensureIdentity(actor, responseSignal)
      } else await respond('accept', responseSignal)
      return canvasId
    },
    decline: (responseSignal) => {
      if (relationship !== 'PENDING') return Promise.reject(new InvitationError('invalid'))
      return respond('decline', responseSignal)
    },
  }
}
