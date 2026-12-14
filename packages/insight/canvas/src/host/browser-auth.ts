/** Canvas HTTP access is restricted to a live owner Peer admitted by WebServer. */
import type { ServerResponse } from 'node:http'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'

/**
 * Restrict a request to the owner and close its response when the Peer is revoked.
 * @param peer - Peer already admitted by WebServer.
 * @param response - Response retained until finish or close.
 * @returns rejection status, or undefined while the owner Peer is live.
 */
export function browserRejection(peer: PeerScope | undefined, response?: ServerResponse): 401 | 403 | undefined {
  if (peer === undefined || peer.signal.aborted) return 401
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- other packages can add non-owner Principal kinds.
  if (peer.principal.kind !== 'owner') return 403
  const { signal } = peer
  if (response !== undefined) {
    const revoke = (): void => { response.destroy() }
    const cleanup = (): void => {
      signal.removeEventListener('abort', revoke)
      response.off('close', cleanup)
      response.off('finish', cleanup)
    }
    response.once('close', cleanup)
    response.once('finish', cleanup)
    signal.addEventListener('abort', revoke, { once: true })
    if (signal.aborted) revoke()
  }
  return undefined
}
