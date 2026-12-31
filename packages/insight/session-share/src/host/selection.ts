/** Prepare and export native conversation turns without copying unrelated Session history. */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import {
  DEFAULT_SESSION_LOG_COMPRESSION_LEVEL, serializeSessionLog, sessionLogExportDeps, streamSessionLogZip,
} from '@deepseek-ai/dsh-session-log-export'
import type {} from '@deepseek-ai/dsh-session-turn-outline/types'
import { MAX_ARCHIVE, MAX_EVENTS, MAX_OUTPUT } from '../archive.ts'
import { ShareFailure } from './failure.ts'
import { readBytes } from './read-bytes.ts'
import { checkExport } from './transcript.ts'

interface ShareTurn {
  seq: SessionSeq
  prompt: string
  response: string
  features: string[]
}

// The native tool cards and retry rows also consume these plugin-owned records.
const processEvents = new Set<string>([
  'tool/ptc-dispatch-start', 'tool/ptc-dispatch', 'todo/write', 'llm/retry', 'llm/retry-started',
])

/**
 * Keep the records consumed by the read-only chat and trajectory views within one outline entry.
 * @param source - Events from one turn start up to the next outline entry.
 * @returns Native records and the selection preview, or no row for an empty turn.
 */
export function shareTurn(source: readonly SessionEvent[]) {
  const first = source[0]
  if (first?.type !== 'turn/start') throw new ShareFailure('changed')
  const prompts: string[] = []
  const features = new Set<string>()
  const events: SessionEvent[] = []
  let response = ''
  let visible = false
  let open = false
  function textOf(content: SessionEvent<'user/message'>['data']['content']) {
    let text = ''
    for (const block of content) {
      if (block.type === 'text') text += block.text
      if (block.type === 'image') features.add('images')
      if (block.type === 'file') features.add('files')
    }
    return text
  }
  for (const event of source) {
    if (event.type === 'turn/start') open = true
    if (!open) continue
    switch (event.type) {
      case 'turn/start':
      case 'step/start':
      case 'step/end':
      case 'assistant/attempt':
      case 'tool/call':
        break
      case 'turn/end':
        open = false
        break
      case 'user/message': {
        if (event.surfaceOp !== 'append' || event.data.source.kind !== 'user') continue
        const prompt = textOf(event.data.content)
        if (prompt.trim()) prompts.push(prompt)
        visible = true
        break
      }
      case 'assistant/message': {
        if (event.surfaceOp !== 'append') continue
        const text = textOf(event.data.message.content)
        if (text.trim()) response = text
        visible = true
        break
      }
      case 'tool/result':
        if (event.surfaceOp !== 'append') continue
        textOf(event.data.message.content)
        break
      default:
        // Session titles, model context, compaction summaries and unrelated plugin events may span turns.
        if (!processEvents.has(event.type)) continue
    }
    events.push(event)
  }
  if (!visible) return undefined
  return { events, row: { seq: first.seq, prompt: prompts.join('\n\n'), response, features: [...features] } }
}

async function readTurns(ctx: Context, id: SessionId, signal: AbortSignal, selected?: ReadonlySet<number>) {
  const live = ctx.sessions.get(id)
  if (live && ctx.agents.turnBoundaryOf(live).openTurnStartSeq !== null) throw new ShareFailure('busy')
  using cut = await ctx.sessionQuery.observeSession(id, { signal })
  const count = cut.persistedEventCount ?? cut.cursor + 1
  const outline = cut.projections?.values.turnOutline
  if (!outline) throw new ShareFailure('unavailable')
  const turns: ShareTurn[] = []
  const events: SessionEvent[] = []
  const { cwd, version } = cut.header
  const digest = createHash('sha256').update(JSON.stringify({ count, cwd, version }))
  let size = 0
  let matched = 0
  for (const [index, { seq }] of outline.entries()) {
    signal.throwIfAborted()
    const end = outline[index + 1]?.seq ?? count
    const source = await cut.data.readEvents(SessionLogOffset(seq), SessionLogOffset(end))
    const turn = shareTurn(source)
    if (!turn) continue
    size += Buffer.byteLength(JSON.stringify(turn.row)) + 1
    if (size > MAX_OUTPUT || turns.length >= MAX_EVENTS) throw new ShareFailure('too_large')
    turns.push(turn.row)
    const include = selected?.has(seq)
    if (include) matched++
    for (const event of turn.events) {
      digest.update(JSON.stringify(event))
      if (!include) continue
      if (events.length >= MAX_EVENTS) throw new ShareFailure('too_large')
      const copy = { ...event, seq: SessionSeq(events.length) }
      // Append-only viewer records cannot cite omitted source events or the old numbering.
      delete copy.sourceEventSeqs
      events.push(copy)
    }
  }
  return { turns, fingerprint: digest.digest('hex'), events, matched, version, cwd }
}

/**
 * Bind confirmation to all releasable records, including tool payloads and attachment references.
 * @param ctx - Owner's Host services.
 * @param id - Root session.
 * @param signal - Request lifetime.
 * @returns Text previews, content indicators and a fingerprint for the one-shot ticket.
 */
export async function previewTurns(ctx: Context, id: SessionId, signal: AbortSignal) {
  const { turns, fingerprint } = await readTurns(ctx, id, signal)
  return { turns, fingerprint }
}

/**
 * Write only selected native events and the attachments referenced by those events.
 * @param ctx - Owner's Host services.
 * @param id - Root session.
 * @param fingerprint - Original preview fingerprint.
 * @param selection - Requested turn start sequences.
 * @param signal - Publication lifetime.
 * @returns The checked, self-contained viewer ZIP in conversation order.
 */
export async function exportTurns(ctx: Context, id: SessionId, fingerprint: string, selection: readonly unknown[], signal: AbortSignal) {
  const ids = new Set<number>()
  if (!selection.length || selection.length > MAX_EVENTS) throw new ShareFailure('invalid')
  for (const seq of selection) {
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0 || ids.has(seq)) throw new ShareFailure('invalid')
    ids.add(seq)
  }
  const snapshot = await readTurns(ctx, id, signal, ids)
  if (snapshot.fingerprint !== fingerprint) throw new ShareFailure('changed')
  if (snapshot.matched !== ids.size) throw new ShareFailure('invalid')
  const { events, version, cwd } = snapshot
  const first = events[0]
  if (!first) throw new ShareFailure('empty')
  const root = SessionId('shared')
  // The viewer resolves relative Markdown image paths against the recorded working directory.
  const needsCwd = events.some(event => event.type === 'assistant/message'
    && event.data.message.content.some(block => block.type === 'tool-call' && block.name === 'read_image'))
  const content = serializeSessionLog({
    version, id: root, isSeeded: false, createdAt: first.time, ...needsCwd && cwd !== undefined && { cwd },
  }, events)
  if (Buffer.byteLength(content) > MAX_OUTPUT) throw new ShareFailure('too_large')
  const { sessionQuery, sessionPersistence, attachments, sessions } = sessionLogExportDeps(ctx)
  if (!sessionQuery || !sessionPersistence || !attachments) throw new ShareFailure('unavailable')
  const stream = streamSessionLogZip({ sessionQuery, sessionPersistence, attachments, sessions },
    content, root, false, DEFAULT_SESSION_LOG_COMPRESSION_LEVEL, signal)
  const bytes = await readBytes(new Response(stream), MAX_ARCHIVE, 'too_large')
  await checkExport(bytes, root, new Map([[root, events.length]]), signal, true)
  return bytes
}
