import { CollaborationError } from './collaboration/protocol'

/** Resolve the signed-in desktop account immediately before binding a personal tool.
 * @returns The account and service environment for subsequent requests.
 */
export async function readDesktopIdentity() {
  const response = await fetch('/desktop-canvas/api/legacy/identity', { credentials: 'same-origin', signal: AbortSignal.timeout(15000) })
  if (!response.ok) throw new CollaborationError('ACTOR_CHANGED', '桌面账号不可用')
  const value: unknown = await response.json()
  if (!value || typeof value !== 'object' || !('userId' in value) || typeof value.userId !== 'string' || !/^[1-9][0-9]*$/.test(value.userId) ||
    !('environment' in value) || (value.environment !== 'test' && value.environment !== 'production')) throw new CollaborationError('ACTOR_CHANGED', '桌面账号信息无效')
  return { userId: value.userId, environment: value.environment }
}
