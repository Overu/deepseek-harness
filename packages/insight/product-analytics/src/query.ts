/** Account-bound reads over canonical Session history and retained runtime observations. */
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-jobs'
import { redactInsightTelemetry } from './redaction.ts'
import { containsSpillNotice, omitSessionEventMedia } from './session-sanitize.ts'
import type { InsightLogInput } from './telemetry-types.ts'

export type { InsightQueryPage, InsightSessionSummary, InsightSessionPage, InsightErrorObservation } from './query-types.ts'
import type { InsightQueryPage, InsightSessionSummary, InsightSessionPage, InsightErrorObservation } from './query-types.ts'

/** Retained account-local runtime records. */
export type InsightReadRecords = (options: { since?: number; sessionId?: string }) => Promise<readonly InsightLogInput[]>

function sanitizeEvent(event: SessionEvent): string {
  return JSON.stringify(redactInsightTelemetry({ ...event, data: omitSessionEventMedia(event) }))
}

function sanitizeRecord(record: InsightLogInput): string {
  return JSON.stringify(redactInsightTelemetry(record))
}

function paginate<T>(items: readonly T[], offset: number, size: number, incomplete: readonly string[]): InsightQueryPage<T> {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > items.length) throw new RangeError('Invalid Insight query offset')
  const next = offset + size
  return { items: items.slice(offset, next), ...(next < items.length ? { nextOffset: next } : {}), incomplete }
}

function questionTurns(events: readonly SessionEvent[], inherited: number): number {
  const turns = new Set<number>()
  const messages = new Set<string>()
  let turn: number | undefined
  for (const [index, event] of events.entries()) {
    if (event.type === 'turn/start') turn = event.data.turn
    if (event.type === 'turn/end') turn = undefined
    if (index < inherited || event.type !== 'user/message' || event.data.source.kind !== 'user') continue
    const id = String(event.data.id)
    if (messages.has(id)) continue
    messages.add(id)
    // Preserve a human input outside a turn as one question, without merging unrelated messages.
    turns.add(turn ?? -index - 1)
  }
  return turns.size
}

function isError(event: SessionEvent): boolean {
  if (event.type === 'job/settled') return event.data.status === 'failed' || event.data.status === 'killed'
  if (event.type === 'tool/result') return event.data.message.isError === true || event.data.error !== undefined
  if (event.type === 'turn/end') return event.data.reason.kind === 'error' || event.data.reason.kind === 'interrupted'
  if (event.type === 'assistant/attempt' || event.type === 'assistant/message') {
    return event.data.stream.some(record => record.type === 'chunk' && record.chunk.type === 'finish'
      && record.chunk.reason.kind === 'error')
  }
  return false
}

/** Queries the corpus of one Host account; callers must separately authorize the caller. */
export class InsightHistoryQuery {
  constructor(
    private readonly query: SessionQueryEngine,
    private readonly userId: string | undefined,
    private readonly pageSize: number,
    private readonly readRecords?: InsightReadRecords,
    private readonly isHistoryIncomplete?: () => boolean,
  ) {
    if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new RangeError('Invalid Insight query page size')
  }

  private authorize(): void {
    if (!this.userId) throw new Error('Insight history requires an account identity')
  }

  /**
   * List Sessions created or active since the requested time.
   * @param since - earliest activity in Unix milliseconds.
   * @param offset - zero-based result offset.
   * @returns a page of summaries and any unavailable Session ids.
   */
  async recentSessions(since: number, offset = 0): Promise<InsightQueryPage<InsightSessionSummary>> {
    this.authorize()
    if (!Number.isSafeInteger(since) || since < 0) throw new RangeError('Invalid Insight query time')
    const records = await this.query.listSessions()
    const summaries: InsightSessionSummary[] = []
    const incomplete: string[] = []
    for (const record of records) {
      try {
        using observed = await this.query.observeSession(record.header.id, { projectionMode: 'none' })
        const lastActivityAt = observed.events.reduce((latest, event) => Math.max(latest, event.time), record.header.createdAt)
        if (lastActivityAt < since) continue
        const hasSpill = observed.events.some(containsSpillNotice)
        summaries.push({ sessionId: String(record.header.id), createdAt: record.header.createdAt, lastActivityAt,
          questionTurns: questionTurns(observed.events, observed.inheritedEventCount), live: record.live,
          persisted: record.persisted, incomplete: hasSpill })
      } catch {
        incomplete.push(String(record.header.id))
      }
    }
    summaries.sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.sessionId.localeCompare(b.sessionId))
    return paginate(summaries, offset, this.pageSize, incomplete)
  }

  /**
   * Read a page of the raw log or the canonical current surface.
   * @param sessionId - account-local Session id.
   * @param mode - canonical raw events or current model surface.
   * @param offset - zero-based event offset.
   * @param capturedThroughSeq - snapshot cursor from a preceding page.
   * @returns serialized redacted event JSON and the snapshot cursor, or throws if it changed.
   */
  async sessionPage(sessionId: string, mode: 'raw' | 'surface', offset = 0, capturedThroughSeq?: number | null): Promise<InsightSessionPage> {
    this.authorize()
    const id = SessionId(sessionId)
    const snapshot = mode === 'raw' ? await this.query.readSession(id) : await this.query.readSurface(id)
    const through = mode === 'raw' ? snapshot.events.at(-1)?.seq ?? null
      : (snapshot as Awaited<ReturnType<SessionQueryEngine['readSurface']>>).capturedThroughSeq
    if (offset > 0 && capturedThroughSeq === undefined) throw new Error('Insight query continuation requires the captured cursor')
    if (capturedThroughSeq !== undefined && through !== capturedThroughSeq) throw new Error('Insight query snapshot changed; restart pagination')
    const incomplete = snapshot.events.some(containsSpillNotice) ? ['spill-reference'] : []
    return { ...paginate(snapshot.events.map(sanitizeEvent), offset, this.pageSize, incomplete),
      capturedThroughSeq: through, inheritedEventCount: snapshot.inheritedEventCount }
  }

  /**
   * Read failed attempts, tool errors, turn failures, and retained runtime errors.
   * @param sessionId - account-local Session id.
   * @param turn - optional turn number; runtime errors without a turn are excluded when supplied.
   * @param offset - zero-based error offset.
   * @returns a page with serialized redacted error JSON and runtime history availability.
   */
  async sessionErrors(sessionId: string, turn?: number, offset = 0): Promise<InsightQueryPage<InsightErrorObservation>> {
    this.authorize()
    const snapshot = await this.query.readSession(SessionId(sessionId))
    const errors: InsightErrorObservation[] = []
    let activeTurn: number | undefined
    const toolTurns = new Map<string, number>()
    let unknownJobTurn = false
    for (const [index, event] of snapshot.events.entries()) {
      if (event.type === 'turn/start') activeTurn = event.data.turn
      if (event.type === 'tool/call') toolTurns.set(event.data.callId, event.data.turn)
      const explicitTurn = 'turn' in event.data && typeof event.data.turn === 'number' ? event.data.turn : undefined
      let eventTurn = explicitTurn ?? activeTurn
      if (event.type === 'job/settled') {
        const call = event.data.toolCall
        eventTurn = call === undefined ? undefined : toolTurns.get(call.rootCallId) ?? toolTurns.get(call.callId)
        if (index >= snapshot.inheritedEventCount && isError(event) && eventTurn === undefined && turn !== undefined) unknownJobTurn = true
      }
      if (index >= snapshot.inheritedEventCount && isError(event) && (turn === undefined || eventTurn === turn)) {
        errors.push({ time: event.time, source: 'session', event: sanitizeEvent(event) })
      }
      if (event.type === 'turn/end') activeTurn = undefined
    }
    const incomplete: string[] = snapshot.events.some(containsSpillNotice) ? ['spill-reference'] : []
    if (snapshot.events.some(event => ['subagent/catalog', 'subagent/descriptor'].includes(event.type))) {
      incomplete.push('related-child-sessions-not-expanded')
    }
    if (unknownJobTurn) incomplete.push('job-turn-unknown')
    incomplete.push('runtime-history-retention-limited', 'runtime-history-memory-only')
    if (this.readRecords === undefined) incomplete.push('runtime-history-unavailable')
    else {
      const records = await this.readRecords({ sessionId })
      if (this.isHistoryIncomplete?.()) incomplete.push('runtime-history-incomplete')
      for (const record of records) {
        if (record.channel !== 'runtime' || !/error/i.test(record.eventName)) continue
        if (turn !== undefined && record.attributes?.turn !== turn) continue
        errors.push({ time: record.timestamp, source: 'runtime', event: sanitizeRecord(record) })
      }
    }
    errors.sort((a, b) => a.time - b.time)
    return paginate(errors, offset, this.pageSize, incomplete)
  }
}
