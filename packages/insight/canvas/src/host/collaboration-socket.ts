import WebSocket, { WebSocketServer, type RawData } from 'ws'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { browserRejection } from './browser-auth.ts'
import { desktopServiceProfile } from './service-environment.ts'
import type { CollaborationIdentity, CollaborationTickets } from './collaboration-tickets.ts'

const PATH = '/desktop-canvas/api/collaboration/socket'
const MAX_MESSAGE = 1_048_576
const MAX_CONNECTIONS = 32
const MAX_PENDING = 64

type Profile = { userId: string; environment: string }
type GetProfile = () => Promise<Profile>
type OpenRemote = (url: URL, origin: string) => WebSocket

function messageBytes(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.from(data)
}

/**
 * Own authenticated local sockets and their corresponding cloud connections.
 * @param getProfile - Reads the current desktop account.
 * @param tickets - Owns issued single-use cloud tickets.
 * @param openRemote - Creates an upstream socket, overridden by isolated tests.
 * @returns an upgrade handler with a close method.
 */
export function createCollaborationSocketHandler(
  getProfile: GetProfile,
  tickets: CollaborationTickets,
  openRemote: OpenRemote = (url, origin) =>
    new WebSocket(url, { headers: { origin }, maxPayload: MAX_MESSAGE, perMessageDeflate: false }),
) {
  const server = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE, perMessageDeflate: false })
  const sockets = new Set<WebSocket>()
  let closed = false
  const handler = (req: IncomingMessage, socket: Duplex, head: Buffer, peer?: PeerScope): void => {
    const target = new URL(req.url ?? '/', 'http://localhost')
    if (closed || !peer || browserRejection(peer) !== undefined || target.pathname !== PATH
      || target.search || sockets.size >= MAX_CONNECTIONS) { socket.destroy(); return }
    server.handleUpgrade(req, socket, head, (local) => {
      sockets.add(local)
      let remote: WebSocket | undefined
      let actor: string | undefined
      let environment: string | undefined
      let canvasId: string | undefined
      let identity: CollaborationIdentity | undefined
      let heartbeat: ReturnType<typeof setInterval> | undefined
      let heartbeatTimeout: ReturnType<typeof setTimeout> | undefined
      let heartbeatRequest: string | undefined
      let pending = 0
      let queue = Promise.resolve()
      const stop = (): void => {
        clearInterval(heartbeat)
        clearTimeout(heartbeatTimeout)
        heartbeatRequest = undefined
        local.terminate()
        remote?.terminate()
      }
      const abort = (): void => { stop() }
      const timeout = setTimeout(stop, 8000)
      timeout.unref()
      peer.signal.addEventListener('abort', abort, { once: true })
      if (peer.signal.aborted) stop()
      local.on('close', () => { clearTimeout(timeout); peer.signal.removeEventListener('abort', abort); sockets.delete(local); stop() })
      local.on('error', stop)
      const dispatch = (work: () => Promise<void>): void => {
        if (++pending > MAX_PENDING) { stop(); return }
        queue = queue.then(work).catch(stop).finally(() => { pending-- })
      }
      const check = async (): Promise<void> => {
        const profile = await getProfile()
        if (profile.userId !== actor || profile.environment !== environment || peer.signal.aborted
          || local.readyState !== WebSocket.OPEN || remote?.readyState !== WebSocket.OPEN) throw new Error('connection changed')
      }
      const startHeartbeat = (): void => {
        if (heartbeat) return
        heartbeat = setInterval(() => {
          dispatch(async () => {
            await check()
            if (heartbeatRequest || !remote || remote.bufferedAmount > MAX_MESSAGE) throw new Error('heartbeat pending')
            const requestId = randomUUID()
            heartbeatRequest = requestId
            heartbeatTimeout = setTimeout(stop, 3000)
            heartbeatTimeout.unref()
            remote.send(JSON.stringify({ type: 'heartbeat', canvasId, requestId, ...identity, payload: {} }))
          })
        }, 5000)
        heartbeat.unref()
      }
      local.on('message', (data: RawData, binary: boolean) => {
        const bytes = messageBytes(data)
        if (binary || bytes.length > MAX_MESSAGE) { stop(); return }
        const text = bytes.toString('utf8')
        dispatch(async () => {
          if (!remote) {
            const input: unknown = JSON.parse(text)
            if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid opening frame')
            const value = input as Record<string, unknown>
            if (Object.keys(value).sort().join(',') !== 'actorUserId,canvasId,ticket' || typeof value.actorUserId !== 'string'
              || !/^[1-9][0-9]*$/.test(value.actorUserId) || typeof value.canvasId !== 'string' || !/^[1-9][0-9]*$/.test(value.canvasId)
              || typeof value.ticket !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.ticket)) throw new Error('invalid opening frame')
            const profile = await getProfile()
            if (profile.userId !== value.actorUserId || profile.environment !== process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT
              || peer.signal.aborted || local.readyState !== WebSocket.OPEN) throw new Error('account changed')
            actor = profile.userId; environment = profile.environment; canvasId = value.canvasId
            const profileDest = desktopServiceProfile()
            const endpoint = new URL('/game-ai-editor-center/api/v2/ws/collaboration', profileDest.api)
            endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
            const binding = tickets.consume(value.ticket, value.canvasId, actor)
            identity = binding.identity
            endpoint.searchParams.set('ticket', binding.ticket)
            remote = openRemote(endpoint, profileDest.web)
            remote.on('error', stop)
            remote.on('close', stop)
            remote.on('message', (message, isBinary) => {
              const bytes = messageBytes(message)
              if (isBinary || bytes.length > MAX_MESSAGE) { stop(); return }
              const text = bytes.toString('utf8')
              dispatch(async () => {
                await check()
                const event: unknown = JSON.parse(text)
                if (!event || typeof event !== 'object' || !('canvasId' in event) || event.canvasId !== canvasId
                  || local.readyState !== WebSocket.OPEN || local.bufferedAmount > MAX_MESSAGE) throw new Error('invalid message')
                local.send(text)
                if ('type' in event && event.type === 'room.ready') {
                  if (!('payload' in event) || !event.payload || typeof event.payload !== 'object'
                    || !('latestCommittedVersion' in event.payload) || typeof event.payload.latestCommittedVersion !== 'string'
                    || !/^(0|[1-9][0-9]*)$/.test(event.payload.latestCommittedVersion)
                    || ('code' in event && event.code !== 'OK')) throw new Error('invalid room readiness')
                  clearTimeout(timeout)
                  startHeartbeat()
                }
                if ('type' in event && event.type === 'heartbeat.ack' && 'requestId' in event && event.requestId === heartbeatRequest) {
                  clearTimeout(heartbeatTimeout)
                  heartbeatTimeout = undefined
                  heartbeatRequest = undefined
                  if (!('code' in event) || event.code !== 'OK') throw new Error('heartbeat rejected')
                }
              })
            })
            return
          }
          await check()
          const event: unknown = JSON.parse(text)
          if (!event || typeof event !== 'object' || !('canvasId' in event) || event.canvasId !== canvasId) throw new Error('invalid message')
          if (remote.readyState !== WebSocket.OPEN || remote.bufferedAmount > MAX_MESSAGE) throw new Error('cloud disconnected')
          remote.send(text)
        })
      })
    })
  }
  return Object.assign(handler, { close(): void { closed = true; for (const socket of sockets) socket.terminate(); server.close() } })
}

/**
 * Register the account-bound real-time channel on the authenticated Host.
 * @param ctx - Plugin context owning the registration.
 * @param getProfile - Reads the current desktop account.
 * @param tickets - Owns issued single-use cloud tickets.
 */
export function registerCollaborationSocket(ctx: Context, getProfile: GetProfile, tickets: CollaborationTickets): void {
  const handler = createCollaborationSocketHandler(getProfile, tickets)
  ctx.effect(() => ctx.webServer.registerUpgrade({ path: PATH, handler }), 'desktop-canvas: collaboration socket')
  ctx.effect(() => () => { handler.close() }, 'desktop-canvas: collaboration sockets')
}
