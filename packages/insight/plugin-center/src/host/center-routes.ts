/** Owner-only routes outlive the installable center. Accepted work belongs to the account Host. */
import type { Context } from '@deepseek-ai/cordis'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import semver from 'semver'
import { z } from 'zod'
import { centerUpdatePath } from '../shared/center-update.ts'
import { createCenterApi, type CenterAccess } from './plugin-center-api.ts'
import { CenterStore } from './center-state.ts'
import { CenterUpdate } from './center-update.ts'
import type { CenterManager } from './center-bundle.ts'

interface Peer { principal: { kind: string }; signal: AbortSignal }
interface Server {
  register(route: {
    kind: 'prefix'
    path: string
    auth: 'required'
    handler: (req: IncomingMessage, res: ServerResponse, peer?: Peer) => Promise<void>
  }): () => void
}

async function body(req: IncomingMessage): Promise<unknown> {
  const buffers: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    if (!Buffer.isBuffer(chunk)) throw new Error('Unexpected request body')
    size += chunk.length
    if (size > 2048) throw new Error('Request too large')
    buffers.push(chunk)
  }
  return JSON.parse(Buffer.concat(buffers).toString('utf8'))
}

export function centerHandler(update: CenterUpdate) {
  return async (req: IncomingMessage, res: ServerResponse, peer?: Peer): Promise<void> => {
    const reply = (code: number, data: object): void => {
      if (res.destroyed || res.writableEnded) return
      res.writeHead(code, {
        'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      })
      res.end(JSON.stringify(data))
    }
    const site = req.headers['sec-fetch-site']
    if (peer?.principal.kind !== 'owner' || peer.signal.aborted || (site && site !== 'same-origin')) {
      reply(403, { message: '请在当前账号的因赛 AI 内操作' })
      return
    }
    const path = req.url?.slice(centerUpdatePath.length)
    if (req.method === 'GET' && path === '/status') {
      reply(200, update.status)
      return
    }
    if (req.method !== 'POST' || req.headers['x-insight-center-update'] !== '1'
      || req.headers['content-type'] !== 'application/json') {
      reply(403, { message: '不支持的操作' })
      return
    }
    try {
      const input = await body(req)
      peer.signal.throwIfAborted()
      if (path === '/loaded') {
        const { version } = z.strictObject({ version: z.string().max(128).refine(value => !!semver.valid(value)) }).parse(input)
        update.observe(version)
        reply(200, await update.settled())
        return
      }
      if (path === '/load-error') {
        z.strictObject({}).parse(input)
        update.observe()
        reply(202, update.status)
        return
      }
      let accepted: boolean
      if (path === '/apply') {
        const { candidateId } = z.strictObject({ candidateId: z.uuid() }).parse(input)
        accepted = update.launch('apply', candidateId)
      } else {
        z.strictObject({}).parse(input)
        if (path !== '/check' && path !== '/retry') {
          reply(404, { message: '未知的插件中心操作' })
          return
        }
        accepted = update.launch(path === '/check' ? 'check' : 'retry')
      }
      if (!accepted) {
        reply(409, { message: '插件状态已变化或正在处理，请稍后重新检查' })
        return
      }
      if (path === '/check') {
        reply(200, await update.settled())
        return
      }
      reply(202, update.status)
    } catch {
      reply(400, { message: '插件中心请求无效' })
    }
  }
}

/**
 * Register the account updater until its Cordis scope is disposed.
 * @param ctx - Scope with the profile, plugin manager, authenticated web server and readiness service.
 * @param access - Desktop account and fixed Harness endpoints for this scope.
 * @returns A promise that settles after registration, before any startup installation.
 */
export async function mountCenterUpdate(ctx: Context, access: CenterAccess): Promise<void> {
  const profile = ctx.get('profileContext') as { home: string; installAnchor: string }
  const manager = ctx.get('pluginManager') as CenterManager
  const server = ctx.get('webServer') as Server
  const ready = ctx.get('appReady') as { onReady(listener: () => void): () => void }
  const manifest = z.object({ name: z.literal('@deepseek-ai/dsh'), version: z.string().refine(value => !!semver.valid(value)) })
    .safeParse(JSON.parse(await readFile(profile.installAnchor, 'utf8')))
  if (!manifest.success) {
    ctx.logger.warn('Cannot resolve the DSH version for enterprise plugins')
    return
  }
  const kernel = manifest.data.version
  const update = new CenterUpdate(manager, createCenterApi(access, kernel),
    new CenterStore(profile.home, kernel), () => ctx.get('hmr') !== undefined)
  ctx.provide('insightCenterUpdate', { beginBusinessChange: () => update.beginBusinessChange() })
  ctx.effect(() => () => update.dispose(), 'insight: drain center operations')
  ctx.effect(() => server.register({
    kind: 'prefix', path: centerUpdatePath, auth: 'required', handler: centerHandler(update),
  }), 'insight: center update routes')
  ctx.effect(() => ready.onReady(() => { update.start() }), 'insight: account startup')
}
