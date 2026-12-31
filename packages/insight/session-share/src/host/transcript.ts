/** Check the exact ZIP that will be encrypted, including tool data and referenced files. */
import { isAppendSurfaceEvent, type SessionId } from '@deepseek-ai/dsh-session'
import type { Context } from '@deepseek-ai/cordis'
import { MAX_ARCHIVE, MAX_FILES, readSessionArchive } from '../archive.ts'
import { ShareFailure } from './failure.ts'
import { readBytes } from './read-bytes.ts'

const privateKey = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/u
const accessKey = /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16}|LTAI[A-Za-z0-9]{16,})/u
const bearer = /\bBearer\s+[a-z0-9._~+/-]{20,}/iu

function checkCredentials(text: string) {
  if (privateKey.test(text) || accessKey.test(text) || bearer.test(text)) throw new ShareFailure('sensitive')
}

/**
 * Capture the persisted event counts for the root and delegated descendants included by /export.
 * @param ctx - Owner's Host services.
 * @param sessionId - Selected root.
 * @param signal - Confirmation request lifetime.
 * @returns One count per included log, excluding cold-read repairs.
 */
export async function captureSession(ctx: Context, sessionId: SessionId, signal: AbortSignal) {
  const lineage = await ctx.sessionQuery.traceSession(sessionId, signal)
  const ids = new Set([sessionId])
  const stack = [...lineage.descendants]
  while (stack.length) {
    const node = stack.pop()
    if (!node || node.session.header.origin !== 'subagent' || ids.has(node.session.header.id)) continue
    ids.add(node.session.header.id)
    if (ids.size > MAX_FILES) throw new ShareFailure('too_large')
    stack.push(...node.descendants)
  }
  const counts = new Map<SessionId, number>()
  for (const id of ids) {
    using cut = await ctx.sessionQuery.observeSession(id, { signal, projectionMode: 'none' })
    counts.set(id, cut.persistedEventCount ?? cut.cursor + 1)
  }
  return counts
}

/**
 * Refuse changes after confirmation, empty conversations and known credentials.
 * @param bytes - ZIP generated from the confirmed logs.
 * @param requireAttachments - Reject missing references when publishing a selection.
 * @param rootId - Confirmed root session.
 * @param counts - Confirmed membership and event counts.
 * @param signal - Publication lifetime.
 */
export async function checkExport(bytes: Uint8Array<ArrayBuffer>, rootId: SessionId,
  counts: ReadonlyMap<SessionId, number>, signal: AbortSignal, requireAttachments = false): Promise<void> {
  const archive = await readSessionArchive(bytes, signal, {
    entry(name, content) {
      if (requireAttachments && name === 'attachments-missing.txt') throw new ShareFailure('missing_attachment')
      checkCredentials(name)
      checkCredentials(Buffer.from(content.buffer, content.byteOffset, content.byteLength).toString('latin1'))
    },
    event(event, index) {
      if (event.seq !== index) throw new ShareFailure('invalid')
      // One displayed credential can span several adjacent text blocks.
      const content = event.type === 'user/message' ? event.data.content
        : event.type === 'assistant/message' ? event.data.message.content : undefined
      if (content) checkCredentials(content.map(block => block.type === 'text' ? block.text : '').join(''))
    },
  })
  if (archive.header.id !== rootId || archive.subagents.size + 1 !== counts.size) throw new ShareFailure('changed')
  for (const [id, count] of counts) {
    const log = id === rootId ? archive : archive.subagents.get(id)
    if (log?.events.length !== count) throw new ShareFailure('changed')
  }
  if (!archive.events.some(event => isAppendSurfaceEvent(event)
    && (event.type === 'assistant/message' || (event.type === 'user/message' && event.data.source.kind === 'user')))) {
    throw new ShareFailure('empty')
  }
}

/**
 * Dispatch only the fixed owner-only Session ZIP route inside the Host.
 * @param ctx - Host that admitted the owner's share request.
 * @param sessionId - Selected root session.
 * @param counts - Logs covered by the confirmation.
 * @param signal - Publication lifetime, including stream cancellation.
 * @returns The original ZIP after checking its membership and contents.
 */
export async function exportSession(ctx: Context, sessionId: SessionId,
  counts: ReadonlyMap<SessionId, number>, signal: AbortSignal) {
  for (const id of counts.keys()) {
    const live = ctx.sessions.get(id)
    if (live && ctx.agents.turnBoundaryOf(live).openTurnStartSeq !== null) throw new ShareFailure('busy')
  }
  const url = new URL('http://localhost/api/session.export')
  url.searchParams.set('sessionId', sessionId)
  url.searchParams.set('includeDescendants', 'true')
  const handler = ctx.connection.createSharedFetchHandler('/api')
  const response = await handler.fetch(new Request(url, { signal }), ctx.connection.browserPeer)
  if (response.status !== 200 || response.headers.get('content-type') !== 'application/zip') {
    await response.body?.cancel()
    throw new ShareFailure('invalid')
  }
  const bytes = await readBytes(response, MAX_ARCHIVE, 'too_large')
  await checkExport(bytes, sessionId, counts, signal)
  return bytes
}
