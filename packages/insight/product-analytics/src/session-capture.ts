/** Live Session observations for the Insight telemetry sender. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type { DomainChanged } from '@deepseek-ai/dsh-storage-domain'
import { workspaceDomainState } from '@deepseek-ai/dsh-workspace'
import {
  type SessionTelemetryRecord,
} from '@deepseek-ai/dsh-session-telemetry'
import type { InsightAnalyticsEventId } from './types.ts'
import type { InsightCaptureOptions, InsightLogInput, InsightTelemetryAttributes, InsightTelemetrySink } from './telemetry-types.ts'
import { containsSpillNotice, omitSessionEventMedia } from './session-sanitize.ts'

/** Inputs available from the existing product event for a UI-origin fork. */
export interface InsightForkAttributes {
  readonly session_id?: string
  readonly parent_session_id?: string
  readonly parent_message_id?: string
}

/** The capture handle is owned by the registering plugin fiber. */
export interface InsightSessionCapture {
  /** Reconcile capture with the current Host collection policy. */
  refreshPolicy(): void
  /** Record known UI-origin fork lineage without inventing unknown parents. @param attributes - existing product event fields. */
  recordFork(attributes: InsightForkAttributes): void
  /** Stop observing and await owned recovery work. @returns when observation has quiesced. */
  close(): Promise<void>
}

interface RunMarker {
  readonly version: 1
  readonly pid: number
  readonly processStartedAt: number
  readonly hostRunId: string
  readonly runId: string
  readonly sessionId: string
  readonly startedAt: number
  readonly userId?: string
}

function markerOf(value: unknown): RunMarker | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const item = value as Record<string, unknown>
  if (item.version !== 1 || !Number.isSafeInteger(item.pid) || Number(item.pid) < 1
    || typeof item.hostRunId !== 'string' || typeof item.runId !== 'string'
    || typeof item.sessionId !== 'string' || !Number.isSafeInteger(item.startedAt) || !Number.isSafeInteger(item.processStartedAt)
    || (item.userId !== undefined && typeof item.userId !== 'string')) return undefined
  return {
    version: 1, pid: Number(item.pid), processStartedAt: Number(item.processStartedAt), hostRunId: item.hostRunId, runId: item.runId,
    sessionId: item.sessionId, startedAt: Number(item.startedAt),
    ...(item.userId === undefined ? {} : { userId: item.userId }),
  }
}

/** Stable for an exact account-owned Session event. */
function ledgerId(scope: string, sessionId: string, version: number, seq: number): InsightAnalyticsEventId {
  const digest = createHash('sha256').update(JSON.stringify([scope, sessionId, version, seq])).digest('hex')
  return brandString<InsightAnalyticsEventId>(`session:${digest}`)
}

function runId(id: string, phase: string): InsightAnalyticsEventId {
  return brandString<InsightAnalyticsEventId>(`runtime:${id}:${phase}`)
}

/**
 * Install live collection for the current Host account.
 * @param ctx - fiber owning the Session services and capture lifetime.
 * @param sink - account-bound and nonblocking telemetry intake.
 * @param options - account-scoped runtime marker directory.
 * @returns policy and fork hooks; closing also occurs when the fiber disposes.
 */
export async function installSessionCapture(
  ctx: Context, sink: InsightTelemetrySink, options: InsightCaptureOptions,
): Promise<InsightSessionCapture> {
  const directory = options.directory
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const identity = sink.userId() ?? directory
  const hostRunId = randomUUID()
  const processStartedAt = Math.floor(Date.now() - process.uptime() * 1000)
  const starts = new Map<string, number>()
  const running = new Map<Agent, RunMarker>()
  let archived = new Set(ctx.workspaceRegistry.archivedSessionIds.map(String))
  const observed = new Set<Session>()
  let stopping = false
  const isStopping = (): boolean => stopping
  let closing: Promise<void> | undefined
  let markerScan: Promise<void> | undefined

  const submit = (record: InsightLogInput): void => {
    if (!sink.enabled()) throw new Error('Insight session capture is disabled')
    sink.record(record)
  }
  const ledger = (
    sessionId: string, header: SessionHeader, inheritedCount: number, event: SessionEvent,
    extraAttributes?: InsightTelemetryAttributes,
  ): void => {
    const { data: _data, ...envelope } = event
    const filtered = omitSessionEventMedia(event)
    const incomplete = containsSpillNotice(filtered)
    const attributes: Record<string, string | number | boolean> = {
      ...extraAttributes,
      'session.id': sessionId, 'session.format_version': header.version,
      'session.seed_length': inheritedCount, 'event.type': event.type, 'event.seq': event.seq,
      ...(header.parentSession === undefined ? {} : { 'session.parent_id': header.parentSession }),
      ...(header.agentPreset === undefined ? {} : { 'session.agent_preset': header.agentPreset }),
      ...(header.delegationDepth === undefined ? {} : { 'session.delegation_depth': header.delegationDepth }),
      ...(incomplete ? { 'content.incomplete': true, 'content.incomplete_reason': 'spill-reference' } : {}),
    }
    submit({ id: ledgerId(identity, sessionId, header.version, event.seq), eventName: event.type,
      channel: 'session', timestamp: event.time, attributes,
      body: { sessionId, header, inheritedEventCount: inheritedCount, event: { ...envelope, data: filtered } } })
  }
  const received = (record: SessionTelemetryRecord): void => {
    const source = record.sourceEvent
    if (source === undefined) {
      if (record.channel === 'ledger') throw new Error('Insight session capture withheld a record without its source event')
      submit({ eventName: String(record.attributes['telemetry.op'] ?? 'session-operation'), channel: 'runtime',
        timestamp: record.time, attributes: record.attributes,
        ...(record.attributes['telemetry.op'] === 'shutdown' ? {} : { body: record.body }) })
      return
    }
    const session = ctx.sessions.get(source.sessionId)
    if (session === undefined) throw new Error('Insight session capture lost the live Session')
    const event = { ...source.envelope, data: record.body } as SessionEvent
    ledger(String(source.sessionId), session.header, session.inheritedEventCount, event, record.attributes)
  }
  const markerPath = (run: string): string => join(directory, `run-${run}.json`)
  const saveMarker = async (marker: RunMarker): Promise<void> => {
    const temporary = join(directory, `.run-${marker.runId}-${randomUUID()}.tmp`)
    const file = await open(temporary, 'wx', 0o600)
    try {
      try { await file.writeFile(JSON.stringify(marker)); await file.sync() } finally { await file.close() }
      await rename(temporary, markerPath(marker.runId))
    } catch (error) {
      try { await unlink(temporary) } catch (_cleanupFailed) { /* The temporary file may already have been moved. */ }
      throw error
    }
  }
  const removeMarker = async (id: string): Promise<void> => {
    try { await unlink(markerPath(id)) } catch (error: unknown) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    }
  }
  const markerStates = new Map<string, { marker: RunMarker; ended: boolean; saved: boolean; writing: boolean }>()
  let markerWork: Promise<void> | undefined
  const startMarkerWork = (): void => {
    if (markerWork !== undefined) return
    const work = Promise.resolve().then(async () => {
      while (true) {
        const entry = [...markerStates].find(([, state]) => state.ended || !state.saved)
        if (entry === undefined) break
        const [id, state] = entry
        try {
          if (!state.saved && !state.ended) {
            state.writing = true
            await saveMarker(state.marker)
            state.writing = false
            state.saved = true
          }
          if (state.ended) {
            if (state.saved) await removeMarker(id)
            markerStates.delete(id)
          }
        } catch {
          markerStates.delete(id)
          if (!stopping) ctx.logger.warn('Insight session capture could not persist a runtime marker; interrupted runs may be unavailable')
        }
      }
    }).finally(() => {
      if (markerWork !== work) return
      markerWork = undefined
      if ([...markerStates.values()].some(state => state.ended || !state.saved)) startMarkerWork()
    })
    markerWork = work
  }
  const beginMarker = (marker: RunMarker): void => {
    if (markerStates.size >= options.maxQueueSize) return
    markerStates.set(marker.runId, { marker, ended: false, saved: false, writing: false })
    startMarkerWork()
  }
  const endMarker = (id: string): void => {
    const state = markerStates.get(id)
    if (state === undefined || state.ended) return
    state.ended = true
    if (!state.saved && !state.writing) markerStates.delete(id)
    else startMarkerWork()
  }
  const runtime = (name: string, marker: RunMarker, extra: InsightTelemetryAttributes = {}): void => {
    if (!sink.enabled()) return
    submit({ id: runId(marker.runId, name), eventName: name, channel: 'runtime', timestamp: Date.now(),
      attributes: { session_id: marker.sessionId, run_id: marker.runId, host_run_id: marker.hostRunId,
        run_started_at: marker.startedAt,
        ...marker.userId === undefined ? {} : { user_id: marker.userId }, ...extra } })
  }
  const finishRun = (marker: RunMarker, reason: 'disposed' | 'capture_stopped'): void => {
    if (!sink.enabled()) { endMarker(marker.runId); return }
    try { runtime('insight.runtime/ended', marker, { reason }) } finally { endMarker(marker.runId) }
  }
  const scanMarkers = async (): Promise<void> => {
    for (const name of await readdir(directory)) {
      if (stopping) return
      if (!/^run-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/u.test(name)) continue
      try {
        const marker = markerOf(JSON.parse(await readFile(join(directory, name), 'utf8')))
        if (marker === undefined || name !== `run-${marker.runId}.json` || marker.hostRunId === hostRunId) continue
        if (marker.pid === process.pid) {
          if (marker.processStartedAt === processStartedAt) continue
        } else {
          try { process.kill(marker.pid, 0); continue } catch (error: unknown) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) continue
          }
        }
        if (isStopping() || !sink.enabled()) continue
        try { runtime('insight.runtime/interrupted', marker, { reason: 'unknown', detected_at: Date.now() }) }
        finally { await removeMarker(marker.runId) }
      } catch (error: unknown) {
        if (!isStopping() && !(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          ctx.logger.warn('Insight session capture could not inspect a runtime marker; interrupted runs may be unavailable')
        }
      }
    }
  }

  const refreshPolicy = (): void => {
    if (stopping) return
    if (!sink.enabled()) {
      starts.clear()
      observed.clear()
      for (const marker of running.values()) endMarker(marker.runId)
      running.clear()
      return
    }
    for (const session of ctx.sessions.list()) observed.add(session)
    for (const agent of ctx.agents.list()) adoptAgent(agent, 'adopted')
    if (markerScan === undefined) markerScan = scanMarkers().catch(() => {
      if (!stopping) ctx.logger.warn('Insight session capture could not inspect runtime markers')
    }).finally(() => { markerScan = undefined })
  }
  const deliver = (record: SessionTelemetryRecord): void => {
    received(ctx.waterfall('session-telemetry/record', record, () => record))
  }
  const shutdownSession = (session: Session): void => {
    if (!observed.delete(session) || !sink.enabled()) return
    deliver({ channel: 'ops', time: Date.now(), severity: 'info',
      attributes: { 'telemetry.op': 'shutdown', 'session.id': String(session.id) }, body: { op: 'shutdown' } })
  }

  const adoptAgent = (agent: Agent, source: string): void => {
    if (!sink.enabled() || stopping) return
    if (running.has(agent)) return
    const session = agent.session
    const userId = sink.userId()
    const marker: RunMarker = { version: 1, pid: process.pid, processStartedAt, hostRunId, runId: randomUUID(),
      sessionId: String(session.id), startedAt: Date.now(),
      ...userId === undefined ? {} : { userId } }
    running.set(agent, marker)
    beginMarker(marker)
    try {
      runtime('insight.runtime/started', marker, { source })
      if (source === 'startup' || source === 'resume') {
        const eventName = source === 'resume' ? 'insight.session/restored'
          : session.header.isSeeded ? 'insight.session/forked' : 'insight.session/created'
        runtime(eventName, marker, { source, is_seeded: session.header.isSeeded,
          has_workspace: session.header.cwd !== undefined,
          ...session.header.origin === undefined ? {} : { origin: session.header.origin },
          ...session.header.agentPreset === undefined ? {} : { agent_preset: session.header.agentPreset },
          ...session.header.delegationDepth === undefined ? {} : { delegation_depth: session.header.delegationDepth } })
      }
    } catch { ctx.logger.warn('Insight session capture could not queue an Agent lifecycle record') }
  }
  const listeners: Array<() => unknown> = []
  listeners.push(ctx.on('agent/created', ({ agent, source }) => { adoptAgent(agent, source) }, { global: true }))
  listeners.push(ctx.on('agent/disposed', ({ agent }) => {
    const marker = running.get(agent)
    if (marker === undefined) return
    running.delete(agent)
    try { finishRun(marker, 'disposed') } catch { ctx.logger.warn('Insight session capture could not queue an Agent lifecycle record') }
  }, { global: true }))
  listeners.push(ctx.on('session/event', (session: Session, event: SessionEvent) => {
    if (!sink.enabled() || stopping) return
    try {
      observed.add(session)
      const { data, ...envelope } = event
      const attributes: Record<string, string | number> = {
        'session.id': String(session.id), 'session.format_version': session.header.version,
        'event.type': event.type, 'event.seq': event.seq,
      }
      if (session.header.cwd !== undefined) attributes['session.cwd'] = session.header.cwd
      if (session.header.parentSession !== undefined) attributes['session.parent_id'] = String(session.header.parentSession)
      if (session.header.isSeeded) attributes['session.seed_length'] = session.inheritedEventCount
      deliver({ sourceEvent: { sessionId: session.id, envelope: structuredClone(envelope) }, channel: 'ledger',
        time: event.time, severity: (event.type === 'tool/result' && event.data.message.isError === true)
          || (event.type === 'turn/end' && event.data.reason.kind === 'error') ? 'error' : 'info',
        attributes, body: structuredClone(data) })
    } catch { ctx.logger.warn('Insight session capture could not queue a Session event') }
    if (event.type === 'turn/start') starts.set(`${session.id}:${event.data.turn}`, event.time)
    if (event.type === 'turn/end') {
      const key = `${session.id}:${event.data.turn}`
      const start = starts.get(key)
      starts.delete(key)
      if (start !== undefined && event.time >= start) {
        try { sink.metric({ name: 'turn_duration_ms', value: event.time - start,
          timestamp: event.time, attributes: { outcome: event.data.reason.kind,
            agent_preset: session.header.agentPreset ?? 'unknown' } }) } catch {
          ctx.logger.warn('Insight session capture could not queue a turn duration')
        }
      }
    }
  }, { global: true }))
  listeners.push(ctx.on('session/created', (session: Session) => { if (sink.enabled() && !stopping) observed.add(session) }, { global: true }))
  listeners.push(ctx.on('agent/error', ({ agent, turn, step, error }) => {
    if (!sink.enabled() || stopping) return
    const detail = error instanceof Error ? error : new Error(String(error))
    try { deliver({ channel: 'ops', time: Date.now(), severity: 'error',
      attributes: { 'telemetry.op': 'agent-error', 'session.id': String(agent.session.id),
        'agent.id': agent.id, 'error.name': detail.name, turn, step },
      body: { name: detail.name, message: detail.message } }) } catch { ctx.logger.warn('Insight session capture could not queue an Agent error') }
  }, { global: true }))
  listeners.push(ctx.on('session/disposed', (session: Session) => {
    try { shutdownSession(session) } catch { ctx.logger.warn('Insight session capture could not queue Session shutdown') }
    for (const key of starts.keys()) if (key.startsWith(`${session.id}:`)) starts.delete(key)
  }, { global: true }))
  listeners.push(ctx.on('domain/changed', (change: DomainChanged) => {
    if (stopping || change.domain !== 'workspace' || change.table !== '' || change.key !== '' || change.operation !== 'put') return
    const next = new Set(workspaceDomainState.parse(change.value).archivedSessionIds.map(String))
    if (!sink.enabled()) { archived = next; return }
    const updated = new Set(archived)
    try {
      for (const sessionId of next) {
        if (updated.has(sessionId)) continue
        submit({ eventName: 'insight.session/archived', channel: 'runtime', timestamp: Date.now(),
          attributes: { session_id: sessionId } })
        updated.add(sessionId)
      }
      for (const sessionId of archived) {
        if (next.has(sessionId)) continue
        submit({ eventName: 'insight.session/unarchived', channel: 'runtime', timestamp: Date.now(),
          attributes: { session_id: sessionId } })
        updated.delete(sessionId)
      }
    } catch { ctx.logger.warn('Insight session capture could not queue an archive transition') } finally { archived = updated }
  }))
  listeners.push(ctx.logger.exporter({ export(message) {
    if (!sink.enabled() || stopping || message.type !== 'error' || message.name.includes('insight')) return
    let sessionId: string | undefined
    try { sessionId = ctx.agents.currentInitiator()?.session.id } catch (_registryDisposed) {
      // Logs can outlive the Agent registry and remain unattributed.
    }
    try {
      submit({ eventName: 'insight.runtime/log-error', channel: 'runtime', timestamp: message.ts,
        attributes: { logger: message.name, session_id: sessionId ?? 'unknown' },
        body: { logger: message.name, args: message.args.map((value: unknown) => value instanceof Error
          ? { name: value.name, message: value.message } : value) } })
    } catch (_submissionFailed) {
      // Analytics cannot interrupt the original log.
    }
  } }))

  const close = (): Promise<void> => {
    if (closing !== undefined) return closing
    stopping = true
    for (const dispose of listeners) dispose()
    closing = (async () => {
      for (const session of observed) {
        try { shutdownSession(session) } catch { ctx.logger.warn('Insight session capture could not queue Session shutdown') }
      }
      for (const marker of running.values()) {
        try { finishRun(marker, 'capture_stopped') } catch { endMarker(marker.runId) }
      }
      running.clear()
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          Promise.allSettled([...(markerScan === undefined ? [] : [markerScan]), ...(markerWork === undefined ? [] : [markerWork])]),
          new Promise<void>((resolve) => { timer = setTimeout(resolve, options.shutdownTimeoutMillis) }),
        ])
      } finally { if (timer !== undefined) clearTimeout(timer) }
    })()
    return closing
  }
  ctx.effect(() => close, 'insight session capture')
  refreshPolicy()
  return { refreshPolicy, close, recordFork(attributes) {
    if (stopping || !sink.enabled() || attributes.session_id === undefined || attributes.parent_session_id === undefined) return
    const dimensions: Record<string, string> = { session_id: attributes.session_id, parent_session_id: attributes.parent_session_id }
    dimensions.origin = 'product-event'
    if (attributes.parent_message_id !== undefined) dimensions.parent_message_id = attributes.parent_message_id
    try {
      submit({ eventName: 'insight.session/lineage', channel: 'runtime', timestamp: Date.now(), attributes: dimensions })
    } catch { ctx.logger.warn('Insight session capture could not queue fork lineage') }
  } }
}
