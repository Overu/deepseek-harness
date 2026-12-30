import { InsightRequestNotSentError } from '@insight-ai/desktop-integration/host'
import { browserRejection } from './browser-auth.ts'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import { registerCanvasRoute, type CanvasActivities } from './activities.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { LoginRequiredError } from './account-errors.ts'
import { canvasHttpClient, desktopServiceProfile } from './service-environment.ts'
import { CanvasAssetApiError, createCanvasAssetApi } from './canvas-assets.ts'
import { UPLOAD_LIBRARY_ID, UPLOAD_TYPE } from '../shared/upload/constants.ts'
import { parseCanvasId } from '../shared/protocol.ts'
import type { CollaborationIdentity, CollaborationTickets } from './collaboration-tickets.ts'

const PREFIX = '/desktop-canvas/api/legacy'
const MAX_REQUEST_BYTES = 20_000_000
const MAX_RESPONSE_BYTES = 30_000_000
const CANVAS_SERVICE_PREFIXES = [
  '/game-ai-editor-center/api/',
  '/game-ai-editor-center/upload/',
  '/game-ai-editor-center/workflow-tool/',
  '/game-ai-editor-center/upscale/',
  '/material-server/asset/',
  '/order-server/api/cost/',
  '/account-service/api/account/',
] as const


class RequestTooLargeError extends Error {}
class ResponseTooLargeError extends Error {}

function send(res: ServerResponse, status: number, error: string): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify({ error }))
}

async function requestBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const value: unknown = chunk
    const bytes = value instanceof Uint8Array ? Buffer.from(value) : typeof value === 'string' ? Buffer.from(value) : undefined
    if (!bytes) throw new Error('Invalid HTTP body bytes')
    total += bytes.length
    if (total > MAX_REQUEST_BYTES) throw new RequestTooLargeError()
    chunks.push(bytes)
  }
  return Buffer.concat(chunks, total)
}

async function responseBody(response: Response): Promise<Buffer> {
  const reader = response.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      const bytes = Buffer.from(value)
      total += bytes.length
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw new ResponseTooLargeError()
      }
      chunks.push(bytes)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

/** Proxy canvas business requests to the fixed Gateway using the desktop login. */
export function gatewayHandler(
  tokenProvider: (signal?: AbortSignal) => Promise<string>,
  transport: typeof fetch = fetch,
  getProfile?: () => Promise<{ userId: string; environment: string }>,
  tickets?: CollaborationTickets,
) {
  return async (req: IncomingMessage, res: ServerResponse, peer?: PeerScope): Promise<void> => {
    const rejection = browserRejection(peer, res)
    if (rejection !== undefined) { send(res, rejection, 'browser session required'); return }

    const rawPath = (req.url ?? '/').split(/[?#]/u, 1)[0]
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (rawPath !== url.pathname || !url.pathname.startsWith(`${PREFIX}/`)) {
      send(res, 404, 'unknown canvas API'); return
    }
    const servicePath = url.pathname.slice(PREFIX.length)
    if (servicePath === '/identity' && req.method === 'GET' && !url.search && getProfile) {
      try {
        const profile = await getProfile()
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ userId: profile.userId, environment: profile.environment }))
      } catch { send(res, 401, '请在桌面客户端重新登录') }
      return
    }
    const documentParser = servicePath === '/document-parser-server/api/documents/parse'
    if (!/^\/[A-Za-z0-9._/-]+$/u.test(servicePath)
      || (!documentParser && !CANVAS_SERVICE_PREFIXES.some(prefix => servicePath.startsWith(prefix)))) {
      send(res, 404, 'unknown canvas API'); return
    }
    const method = req.method
    const invitationPath = servicePath === '/game-ai-editor-center/api/v2/canvas-invitations'
      || servicePath.startsWith('/game-ai-editor-center/api/v2/canvas-invitations/')
    if (invitationPath && !/^\/game-ai-editor-center\/api\/v2\/canvas-invitations\/(?:preview|accept|decline)$/u.test(servicePath)) {
      send(res, 404, 'unknown canvas API'); return
    }
    if (invitationPath && (method !== 'POST' || url.search)) { send(res, 405, 'POST required'); return }
    if (documentParser && (method !== 'POST' || url.search)) { send(res, 405, 'POST required'); return }
    const memberPath = /^\/game-ai-editor-center\/api\/v2\/canvases\/[1-9][0-9]*\/collaborators\/(?:me|[1-9][0-9]*)$/u.test(servicePath)
    const quotaPath = /^\/game-ai-editor-center\/api\/v2\/canvases\/[1-9][0-9]*\/collaborators\/[1-9][0-9]*\/quota$/u.test(servicePath)
    const membershipMutation = (method === 'DELETE' && memberPath) || (method === 'PATCH' && quotaPath)
    if (method !== 'GET' && method !== 'POST' && method !== 'PUT' && !membershipMutation) {
      send(res, 405, 'unsupported method'); return
    }
    if (membershipMutation && (!getProfile || typeof req.headers['x-canvas-actor'] !== 'string')) {
      send(res, 403, '画布账号已变化，请重新读取'); return
    }
    const isUploadCredentials = servicePath === '/game-ai-editor-center/upload/sts/token'
    if (isUploadCredentials && method !== 'POST') { send(res, 405, 'POST required'); return }
    if (isUploadCredentials && url.search) { send(res, 400, 'invalid query'); return }
    if ([...url.searchParams.keys()].some(key => /^(?:token|authorization|access_token)$/iu.test(key))) {
      send(res, 400, 'invalid query'); return
    }

    const contentType = req.headers['content-type']
    if (method !== 'GET' && contentType !== undefined
      && (typeof contentType !== 'string' || !/^application\/json(?:\s*;|$)/iu.test(contentType))) {
      send(res, 415, 'JSON required'); return
    }
    const length = Number(req.headers['content-length'])
    if (method !== 'GET' && Number.isFinite(length) && length > MAX_REQUEST_BYTES) {
      send(res, 413, 'canvas request too large'); return
    }

    const clientAbort = new AbortController()
    res.once('close', () => { if (!res.writableEnded) clientAbort.abort() })
    const signal = AbortSignal.any([clientAbort.signal, AbortSignal.timeout(30000)])
    try {
      const collaboration = /^\/game-ai-editor-center\/api\/v2\/canvases\/[1-9][0-9]*(?:\/|$)/u.test(servicePath)
      const actor = req.headers['x-canvas-actor']
      const boundUpload = actor !== undefined && (isUploadCredentials || [
        '/game-ai-editor-center/upload/asset',
        '/material-server/asset/getByFileUrl',
        '/material-server/asset/addList',
      ].includes(servicePath))
      const body = method === 'GET' ? undefined : await requestBody(req)
      if (invitationPath) {
        let input: unknown
        try { input = JSON.parse(body?.toString('utf8') ?? '') }
        catch { send(res, 400, 'invalid invitation request'); return }
        if (!input || typeof input !== 'object' || Array.isArray(input)
          || Object.keys(input).length !== 1 || !('token' in input)
          || typeof input.token !== 'string' || !/^[A-Za-z0-9_.-]{1,256}$/u.test(input.token)) {
          send(res, 400, 'invalid invitation request'); return
        }
        if (req.headers['x-canvas-environment'] !== 'test' && req.headers['x-canvas-environment'] !== 'production') {
          send(res, 403, '画布账号已变化，请重新读取'); return
        }
      }
      const boundEditor = servicePath === '/game-ai-editor-center/api/editor-project'
        || servicePath === '/game-ai-editor-center/api/editor-project/get'
        || (actor !== undefined && servicePath === '/material-server/asset/aggregateQuery')
      const boundCanvasWrite = actor !== undefined && [
        '/game-ai-editor-center/api/canvas/get',
        '/game-ai-editor-center/api/canvas/partialUpdate',
        '/game-ai-editor-center/api/canvas/saveOrUpdate',
        '/game-ai-editor-center/api/canvas/share',
      ].includes(servicePath)
      const externalTask = servicePath === '/game-ai-editor-center/api/v2/workflow/external-task'
        || servicePath === '/game-ai-editor-center/api/v2/workflow/external-task/result'
      const workflowPath = servicePath === '/game-ai-editor-center/api/v2/workflow/invoke'
        || servicePath === '/game-ai-editor-center/api/v2/workflow/getTask'
      const boundExternalTask = actor !== undefined &&
        (externalTask || servicePath === '/game-ai-editor-center/api/v2/workflow/external-task/list')
      const boundExternalQuote = actor !== undefined && servicePath === '/order-server/api/cost/externalTask'
      let collaborationRun = externalTask && url.searchParams.has('canvasId')
      if (workflowPath && method === 'POST') {
        let params: unknown
        try { params = JSON.parse(body?.toString('utf8') ?? '') }
        catch { send(res, 400, 'invalid workflow request'); return }
        collaborationRun = actor !== undefined || (!!params && typeof params === 'object' && !Array.isArray(params)
          && ('expectedCanvasVersion' in params || 'commandId' in params))
      }
      if (collaborationRun && (url.searchParams.getAll('canvasId').length !== 1
        || !/^[1-9][0-9]*$/u.test(url.searchParams.get('canvasId') ?? ''))) {
        send(res, 400, 'invalid canvas'); return
      }
      if ((invitationPath || boundUpload || collaborationRun || boundExternalTask || boundExternalQuote || boundEditor || boundCanvasWrite || documentParser) && (typeof actor !== 'string' || !/^[1-9][0-9]*$/u.test(actor) || !getProfile)) {
        send(res, 403, '画布账号已变化，请重新读取'); return
      }
      const accountBound =
        invitationPath ||
        collaboration ||
        boundUpload ||
        collaborationRun ||
        boundExternalTask ||
        boundExternalQuote ||
        boundEditor ||
        boundCanvasWrite ||
        documentParser
      const expectedEnvironment = req.headers['x-canvas-environment']
      if (accountBound && expectedEnvironment !== undefined && expectedEnvironment !== 'test' && expectedEnvironment !== 'production') {
        send(res, 403, '画布账号已变化，请重新读取'); return
      }
      const wrongEnvironment = (environment: string) => environment !== process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT
        || (expectedEnvironment !== undefined && environment !== expectedEnvironment)
      if (accountBound && getProfile) {
        const profile = await getProfile()
        const initialRead = method === 'GET' && /^\/game-ai-editor-center\/api\/v2\/canvases\/[1-9][0-9]*$/u.test(servicePath)
        if ((!initialRead && typeof actor !== 'string') || (actor !== undefined && actor !== profile.userId)
          || wrongEnvironment(profile.environment)) {
          send(res, 403, '画布账号已变化，请重新读取'); return
        }
      }
      signal.throwIfAborted()
      let uploadFileName: string | undefined
      let uploadCanvasId: string | undefined
      if (isUploadCredentials) {
        let params: unknown
        try { params = JSON.parse(body?.toString('utf8') ?? '') }
        catch { send(res, 400, 'invalid upload request'); return }
        if (!params || typeof params !== 'object' || Array.isArray(params)
          || !('fileName' in params) || typeof params.fileName !== 'string' || !params.fileName.trim()
          || !('libraryId' in params) || params.libraryId !== UPLOAD_LIBRARY_ID
          || !('type' in params) || params.type !== UPLOAD_TYPE) {
          send(res, 400, 'invalid upload request'); return
        }
        if ('canvasId' in params) {
          if (typeof params.canvasId !== 'string' || params.canvasId.length > 19 || !parseCanvasId(params.canvasId)) {
            send(res, 400, 'invalid canvas'); return
          }
          if (!boundUpload || typeof actor !== 'string' || !getProfile) {
            send(res, 403, '画布账号已变化，请重新读取'); return
          }
          uploadCanvasId = params.canvasId
        }
        uploadFileName = params.fileName
      }
      const guardedTokenProvider = accountBound && getProfile && typeof actor === 'string'
        ? async (requestSignal?: AbortSignal): Promise<string> => {
          const token = await tokenProvider(requestSignal)
          const profile = await getProfile()
          if (profile.userId !== actor || wrongEnvironment(profile.environment)) {
            throw new Error('canvas account changed')
          }
          return token
        }
        : tokenProvider
      if (uploadFileName !== undefined) {
        // Resolve the identity with the same token used for STS; never trust an iframe userId.
        const assets = createCanvasAssetApi({ tokenProvider: guardedTokenProvider, transport })
        const identity = await assets.getIdentity(signal)
        if (boundUpload && identity.userId !== actor) { send(res, 403, '画布账号已变化，请重新读取'); return }
        if (boundUpload && getProfile) {
          const profile = await getProfile()
          if (profile.userId !== actor || wrongEnvironment(profile.environment)) {
            send(res, 403, '画布账号已变化，请重新读取'); return
          }
        }
        const credentials = await assets.getUploadCredentials(uploadFileName, identity, signal, uploadCanvasId)
        if (clientAbort.signal.aborted) return
        if (boundUpload && getProfile) {
          const profile = await getProfile()
          if (profile.userId !== actor || wrongEnvironment(profile.environment)) {
            send(res, 403, '画布账号已变化，请重新读取'); return
          }
        }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        res.end(JSON.stringify(credentials))
        return
      }
      const http = canvasHttpClient(desktopServiceProfile(), guardedTokenProvider, transport)
      const upstream = await http.request(`${servicePath}${url.search}`, {
        method, signal,
        ...(body === undefined ? {} : { body: body.toString('utf8'), headers: { 'content-type': 'application/json' } }),
      })
      if (clientAbort.signal.aborted) return
      const upstreamType = upstream.headers.get('content-type') ?? ''
      if (!/^application\/(?:json|[a-z0-9._-]+\+json)(?:\s*;|$)/iu.test(upstreamType)) {
        send(res, upstream.ok ? 502 : upstream.status, '画布服务返回了非 JSON 响应')
        return
      }
      const upstreamLength = Number(upstream.headers.get('content-length'))
      if (Number.isFinite(upstreamLength) && upstreamLength > MAX_RESPONSE_BYTES) {
        throw new ResponseTooLargeError()
      }
      let bytes = await responseBody(upstream)
      if (accountBound && getProfile && actor !== undefined) {
        const profile = await getProfile()
        if (profile.userId !== actor || wrongEnvironment(profile.environment)) {
          // The upstream request may already have committed under the old account.
          send(res, 502, '画布账号已变化，请核对原操作'); return
        }
      }
      const ticketPath = /^\/game-ai-editor-center\/api\/v2\/canvases\/([1-9][0-9]*)\/(?:sessions(?:\/resume)?|subscriptions)$/u
        .exec(servicePath)
      if (ticketPath && tickets && upstream.ok) {
        const envelope: unknown = JSON.parse(bytes.toString('utf8'))
        if (typeof actor !== 'string' || !envelope || typeof envelope !== 'object' || !('code' in envelope) || envelope.code !== 'OK'
          || !('data' in envelope) || !envelope.data || typeof envelope.data !== 'object'
          || !('actorUserId' in envelope.data) || envelope.data.actorUserId !== actor) {
          throw new Error('invalid collaboration ticket response')
        }
        const data = envelope.data
        if (!('ticket' in data) || typeof data.ticket !== 'string'
          || !('ticketExpiresAt' in data) || typeof data.ticketExpiresAt !== 'string') throw new Error('invalid collaboration ticket response')
        let identity: CollaborationIdentity | undefined
        if (!servicePath.endsWith('/subscriptions')) {
          if (!('sessionId' in data) || typeof data.sessionId !== 'string' || !data.sessionId
            || !('sessionEpoch' in data) || typeof data.sessionEpoch !== 'string' || !/^[1-9][0-9]*$/.test(data.sessionEpoch)
            || !('connectionId' in data) || typeof data.connectionId !== 'string' || !data.connectionId
            || data.sessionId.length > 64 || data.connectionId.length > 64) throw new Error('invalid collaboration session')
          identity = { sessionId: data.sessionId, sessionEpoch: data.sessionEpoch, connectionId: data.connectionId }
        }
        data.ticket = tickets.issue(data.ticket, ticketPath[1], actor, data.ticketExpiresAt, identity)
        bytes = Buffer.from(JSON.stringify(envelope))
      }
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- The client may disconnect during the awaited read.
      if (clientAbort.signal.aborted) return
      res.writeHead(upstream.status, {
        'content-type': upstreamType,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      res.end(bytes)
    } catch (failure) {
      if (clientAbort.signal.aborted || res.destroyed) return
      const error = failure instanceof InsightRequestNotSentError ? failure.cause : failure
      if (error instanceof LoginRequiredError) { send(res, 401, '请在桌面客户端重新登录'); return }
      if (error instanceof RequestTooLargeError) { send(res, 413, '画布请求过大'); return }
      if (error instanceof ResponseTooLargeError) { send(res, 502, '画布响应过大'); return }
      if (signal.aborted || (error instanceof Error && error.name === 'TimeoutError')) {
        send(res, 504, '画布请求超时'); return
      }
      if (error instanceof CanvasAssetApiError) {
        send(res, error.code === 'AUTH_REQUIRED' ? 401 : 502, error.message); return
      }
      send(res, 502, '画布服务暂时不可用')
    }
  }
}

export function registerGatewayRoute(ctx: Context, tokenProvider: (signal?: AbortSignal) => Promise<string>,
  activities?: CanvasActivities, tickets?: CollaborationTickets): void {
  ctx.effect(() => registerCanvasRoute(ctx, activities, { kind: 'prefix', path: PREFIX,
    handler: gatewayHandler(tokenProvider, fetch, () => ctx.insightAccount.getProfile(), tickets) }), 'desktop-canvas: gateway')
}
