/** Canvas HTTP admission follows Connection's Host, Origin, credential and Peer policy. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'

/** Connection's current request admission service. */
export type BrowserConnection = Pick<HostConnectionHandle, 'admit'>

/**
 * Admit a browser request and close its response when the admitted Peer is revoked.
 * @param connection - Connection owning source checks and credential verification.
 * @param request - Current HTTP request.
 * @param response - Response retained until finish or close; omitted for later admission checks.
 * @returns rejection status, or undefined while the request represents a live Peer.
 */
export function browserRejection(connection: BrowserConnection, request: IncomingMessage,
  response?: ServerResponse): 401 | 403 | 503 | undefined {
  const admission = connection.admit(request)
  if ('rejection' in admission) return admission.rejection
  if (admission.peer.principal.kind !== 'owner') return 403
  const { signal } = admission.peer
  if (signal.aborted) return 401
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
