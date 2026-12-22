/** Owner-only confirmation and one-shot export of a complete conversation. */
import { randomBytes } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@insight-ai/desktop-integration/host'
import { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { ShareFailure } from './failure.ts'
import { publish, resolveSite, type Config } from './site.ts'
import { shareMessages } from './transcript.ts'

export type { Config }
/** Cordis plugin identity. */
export const name = 'insight-session-share'
/** The agent owns the current turn projection for live sessions. */
export const inject = ['connection', 'sessionQuery', 'sessions', 'agents']

function json(value: object, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
}

interface Ticket {
  scope: string
  sessionId: SessionId
  cursor: number
  expires: number
}

/** Register owner-only routes, dropping all unfinished confirmations on disposal.
 * @param ctx - Current Cordis host scope.
 * @param config - Deployment settings supplied by the host.
 */
export function apply(ctx: Context, config: Config): void {
  const site = resolveSite(config)
  const enabled = () => !!site && (site.kind === 'directory' || !!ctx.get('insightAccount'))
  const lifetime = new AbortController()
  const tickets = new Map<string, Ticket>()
  const pending = new Set<SessionId>()
  const account = () => ctx.get('insightAccount')?.getAccountScope() ?? process.env.DSH_HOME ?? ''
  ctx.effect(() => () => { lifetime.abort(); tickets.clear() }, 'session-share: lifetime')

  async function handle(request: Request, operation: 'prepare' | 'publish') {
    if (!site || !enabled()) throw new ShareFailure('unavailable')
    const identity = ctx.get('insightAccount')
    if (request.headers.get('x-insight-share') !== '1'
      || request.headers.get('content-type')?.split(';')[0] !== 'application/json') throw new ShareFailure('forbidden')
    const body: unknown = await request.json()
    if (!body || typeof body !== 'object' || !('sessionId' in body) || typeof body.sessionId !== 'string'
      || !/^[A-Za-z0-9_-]{1,256}$/u.test(body.sessionId)
      || Object.keys(body).length !== (operation === 'prepare' ? 1 : 2)) throw new ShareFailure('invalid')
    const sessionId = SessionId(body.sessionId)
    const scope = account()
    if (pending.has(sessionId)) throw new ShareFailure('busy')
    const signal = AbortSignal.any([request.signal, lifetime.signal, AbortSignal.timeout(site.requestTimeoutMs)])
    const check = () => {
      signal.throwIfAborted()
      if (account() !== scope) throw new ShareFailure('changed')
    }
    const observe = () => ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' })
    if (operation === 'prepare') {
      using cut = await observe()
      check()
      for (const [id, entry] of tickets) {
        if (entry.expires <= Date.now()) tickets.delete(id)
      }
      const oldest = tickets.keys().next()
      if (tickets.size >= 128 && !oldest.done) tickets.delete(oldest.value)
      const ticket = randomBytes(24).toString('base64url')
      tickets.set(ticket, { sessionId, scope, cursor: cut.cursor, expires: Date.now() + site.ticketLifetimeMs })
      return json({ ticket })
    }
    if (!('ticket' in body) || typeof body.ticket !== 'string') throw new ShareFailure('invalid')
    const entry = tickets.get(body.ticket)
    tickets.delete(body.ticket)
    if (!entry || entry.expires <= Date.now()) throw new ShareFailure('expired')
    if (entry.sessionId !== sessionId || entry.scope !== scope) throw new ShareFailure('changed')
    pending.add(sessionId)
    try {
      using cut = await observe()
      if (cut.cursor !== entry.cursor) throw new ShareFailure('changed')
      const live = ctx.sessions.get(sessionId)
      if (live && ctx.agents.turnBoundaryOf(live).openTurnStartSeq !== null) throw new ShareFailure('busy')
      // Export the actual message payloads at this cursor, including the inherited prefix.
      const events = await cut.data.readEvents(undefined, SessionLogOffset(cut.cursor + 1))
      if (events.length !== cut.cursor + 1) throw new ShareFailure('changed')
      check()
      const url = await publish(site, shareMessages(events), signal, identity && {
        check,
        async getAccessToken(requestSignal) {
          check()
          const token = await identity.getAccessToken(requestSignal)
          check()
          return token
        },
      })
      check()
      return json({ url })
    } finally {
      pending.delete(sessionId)
    }
  }

  for (const operation of ['status', 'prepare', 'publish'] as const) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: '/api/insight/session-share/' + operation,
      methods: [operation === 'status' ? 'GET' : 'POST'], requestBody: 'buffered',
      async fetch(request) {
        try {
          if (operation === 'status') return json({ enabled: enabled() })
          return await handle(request, operation)
        } catch (error) {
          const code = error instanceof ShareFailure ? error.reason : 'invalid'
          return json({ code }, code === 'forbidden' ? 403 : 400)
        }
      },
    }), 'session-share: ' + operation)
  }
}
