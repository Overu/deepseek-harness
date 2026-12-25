import { randomUUID } from 'node:crypto'

export type CollaborationIdentity = { sessionId: string; sessionEpoch: string; connectionId: string }

/**
 * Keep cloud tickets in the Host and issue short-lived, one-use local handles.
 * @returns the owner of the account-bound ticket handles.
 */
export function createCollaborationTickets() {
  const entries = new Map<string, { ticket: string; canvasId: string; actor: string; expires: number; identity?: CollaborationIdentity }>()
  const prune = (): void => { for (const [key, value] of entries) if (value.expires <= Date.now()) entries.delete(key) }
  return {
    issue(ticket: string, canvasId: string, actor: string, expiresAt: string, identity?: CollaborationIdentity): string {
      prune()
      const expires = Date.parse(expiresAt)
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(ticket) || !Number.isFinite(expires) || expires <= Date.now() || entries.size >= 128) throw new Error('invalid ticket')
      const handle = randomUUID()
      entries.set(handle, { ticket, canvasId, actor, expires: Math.min(expires, Date.now() + 30000), ...(identity && { identity }) })
      return handle
    },
    consume(handle: string, canvasId: string, actor: string): { ticket: string; identity: CollaborationIdentity | undefined } {
      prune()
      const value = entries.get(handle)
      entries.delete(handle)
      if (!value || value.canvasId !== canvasId || value.actor !== actor) throw new Error('invalid ticket')
      return { ticket: value.ticket, identity: value.identity }
    },
    clear(): void { entries.clear() },
  }
}
export type CollaborationTickets = ReturnType<typeof createCollaborationTickets>
