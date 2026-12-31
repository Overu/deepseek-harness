/** Owner-only confirmation and one-shot export of selected turns or a full Session ZIP. */
import { randomBytes } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@insight-ai/desktop-integration/host'
import { SessionId } from '@deepseek-ai/dsh-session'
import { exportTurns, previewTurns } from './selection.ts'
import { ShareFailure } from './failure.ts'
import { publish, resolveSite, type Config } from './site.ts'
import { captureSession, exportSession } from './transcript.ts'

export type { Config }
/** Cordis plugin identity. */
export const name = 'insight-session-share'
/** The agent owns the current turn projection for live sessions. */
export const inject = ['connection', 'sessionQuery', 'sessions', 'agents']

function json(value: object, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
}

type Ticket = {
  scope: string
  sessionId: SessionId
  expires: number
} & (
  | { format: 'session-turns'; fingerprint: string }
  | { format: 'session-zip'; counts: ReadonlyMap<SessionId, number> }
)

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
    const format = request.headers.get('x-insight-share')
    const selectable = format === 'session-turns'
    if ((!selectable && format !== 'session-zip')
      || request.headers.get('content-type')?.split(';')[0] !== 'application/json') throw new ShareFailure('forbidden')
    const publishFields = selectable ? 3 : 2
    const body: unknown = await request.json()
    if (!body || typeof body !== 'object' || !('sessionId' in body) || typeof body.sessionId !== 'string'
      || !/^[A-Za-z0-9_-]{1,256}$/u.test(body.sessionId)
      || Object.keys(body).length !== (operation === 'prepare' ? 1 : publishFields)) throw new ShareFailure('invalid')
    const sessionId = SessionId(body.sessionId)
    const scope = account()
    if (pending.has(sessionId)) throw new ShareFailure('busy')
    const signal = AbortSignal.any([request.signal, lifetime.signal, AbortSignal.timeout(site.requestTimeoutMs)])
    const check = () => {
      signal.throwIfAborted()
      if (account() !== scope) throw new ShareFailure('changed')
    }
    if (operation === 'prepare') {
      const snapshot = selectable
        ? await previewTurns(ctx, sessionId, signal)
        : { counts: await captureSession(ctx, sessionId, signal) }
      check()
      for (const [id, entry] of tickets) {
        if (entry.expires <= Date.now()) tickets.delete(id)
      }
      const oldest = tickets.keys().next()
      if (tickets.size >= 128 && !oldest.done) tickets.delete(oldest.value)
      const ticket = randomBytes(24).toString('base64url')
      const base = { sessionId, scope, expires: Date.now() + site.ticketLifetimeMs }
      if ('turns' in snapshot) {
        tickets.set(ticket, { ...base, format: 'session-turns', fingerprint: snapshot.fingerprint })
        return json({ ticket, turns: snapshot.turns })
      }
      tickets.set(ticket, { ...base, format: 'session-zip', counts: snapshot.counts })
      return json({ ticket })
    }
    if (!('ticket' in body) || typeof body.ticket !== 'string') throw new ShareFailure('invalid')
    const entry = tickets.get(body.ticket)
    tickets.delete(body.ticket)
    if (!entry || entry.expires <= Date.now()) throw new ShareFailure('expired')
    if (entry.sessionId !== sessionId || entry.scope !== scope) throw new ShareFailure('changed')
    // A missing selection or a protocol switch must never widen the scope to the full log.
    if (entry.format !== format) throw new ShareFailure('invalid')
    pending.add(sessionId)
    try {
      let archive: Uint8Array<ArrayBuffer>
      if (entry.format === 'session-turns') {
        if (!('selection' in body) || !Array.isArray(body.selection)) throw new ShareFailure('invalid')
        archive = await exportTurns(ctx, sessionId, entry.fingerprint, body.selection, signal)
      } else {
        archive = await exportSession(ctx, sessionId, entry.counts, signal)
      }
      check()
      const url = await publish(site, archive, signal, identity && {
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
