/** Live and restored Session observations for the Insight telemetry sender. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { DomainChanged } from '@deepseek-ai/dsh-storage-domain'
import { workspaceDomainState } from '@deepseek-ai/dsh-workspace'
import {
  SessionTelemetryBackend, SessionTelemetryCoordinator,
  type SessionTelemetryRecord, type SessionTelemetrySharingStatus,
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

/** Stable for an exact account-owned Session event across replay and Host restart. */
function ledgerId(scope: string, sessionId: string, version: number, seq: number): InsightAnalyticsEventId {
  const digest = createHash('sha256').update(JSON.stringify([scope, sessionId, version, seq])).digest('hex')
  return brandString<InsightAnalyticsEventId>(`session:${digest}`)
}

function runId(id: string, phase: string): InsightAnalyticsEventId {
  return brandString<InsightAnalyticsEventId>(`runtime:${id}:${phase}`)
}

/**
 * Install live collection and canonical recovery for the current Host account.
 * @param ctx - fiber owning the Session services and capture lifetime.
 * @param sink - durable, account-bound and nonblocking telemetry intake.
 * @param options - account-scoped recovery directory and scan limits.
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
  let coordinatorFiber: Fiber | undefined
  let policyWork = Promise.resolve()
  let recovery: Promise<void> | undefined
  let stopping = false
  let closing: Promise<void> | undefined
  const abort = new AbortController()
  const cancelled = (): boolean => abort.signal.aborted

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
  class Backend extends SessionTelemetryBackend {
    override get sharing(): SessionTelemetrySharingStatus { return sink.enabled() ? 'full' : 'disabled' }
    override emit(record: SessionTelemetryRecord): void { received(record) }
    override async shutdown(): Promise<void> { /* Sender owns the queue and its drain. */ }
  }
  class Capture {
    static inject = ['sessions', 'sessionTelemetry']
    constructor(inner: Context) {
      new SessionTelemetryCoordinator(inner, inner.sessionTelemetry, { capture: 'live', includeHistory: true })
    }
  }
  const providerFiber = await ctx.plugin(Backend)

  const markerPath = (run: string): string => join(directory, `run-${run}.json`)
  const saveMarker = async (marker: RunMarker): Promise<void> => {
    const temporary = join(directory, `.run-${marker.runId}-${randomUUID()}.tmp`)
    const file = await open(temporary, 'wx', 0o600)
    try {
      try { await file.writeFile(JSON.stringify(marker)); await file.sync() } finally { await file.close() }
      await rename(temporary, markerPath(marker.runId))
    } catch (error) {
      try { await unlink(temporary) } catch { /* The temporary file may already have been moved. */ }
      throw error
    }
  }
  const removeMarker = async (id: string): Promise<void> => {
    try { await unlink(markerPath(id)) } catch (error: unknown) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    }
  }
  let markers = Promise.resolve()
  const queueMarker = (operation: () => Promise<void>): void => {
    markers = markers.then(operation).catch(() => {
      ctx.logger.warn('Insight session capture could not persist a runtime marker; interrupted runs may be unavailable')
    })
  }
  const runtime = (name: string, marker: RunMarker, extra: InsightTelemetryAttributes = {}): void => {
    if (!sink.enabled()) return
    submit({ id: runId(marker.runId, name), eventName: name, channel: 'runtime', timestamp: Date.now(),
      attributes: { session_id: marker.sessionId, run_id: marker.runId, host_run_id: marker.hostRunId,
        run_started_at: marker.startedAt,
        ...marker.userId === undefined ? {} : { user_id: marker.userId }, ...extra } })
  }
  const finishRun = (marker: RunMarker, reason: 'disposed' | 'capture_stopped'): void => {
    if (!sink.enabled()) { queueMarker(() => removeMarker(marker.runId)); return }
    runtime('insight.runtime/ended', marker, { reason })
    if (sink.whenDurable !== undefined) queueMarker(async () => {
      await sink.whenDurable?.(runId(marker.runId, 'insight.runtime/ended'))
      await removeMarker(marker.runId)
    })
  }
  const scanMarkers = async (): Promise<void> => {
    for (const name of await readdir(directory)) {
      if (!/^run-[0-9a-f-]+\.json$/u.test(name)) continue
      try {
        const marker = markerOf(JSON.parse(await readFile(join(directory, name), 'utf8')))
        if (marker === undefined || marker.hostRunId === hostRunId) continue
        if (marker.pid === process.pid) {
          if (marker.processStartedAt === processStartedAt) continue
        } else {
          try { process.kill(marker.pid, 0); continue } catch (error: unknown) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) continue
          }
        }
        if (!sink.enabled()) continue
        const id = runId(marker.runId, 'insight.runtime/interrupted')
        runtime('insight.runtime/interrupted', marker, { reason: 'unknown', detected_at: Date.now() })
        if (sink.whenDurable !== undefined) {
          await sink.whenDurable(id)
          await removeMarker(marker.runId)
        }
      } catch (error: unknown) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          ctx.logger.warn('Insight session capture could not inspect a runtime marker; interrupted runs may be unavailable')
        }
      }
    }
  }

  const recover = async (): Promise<void> => {
    if (!sink.enabled() || stopping) return
    await scanMarkers()
    const persistence = ctx.get('sessionPersistence')
    if (persistence === undefined) return
    for (const snapshot of await persistence.list({ signal: abort.signal })) {
      if (cancelled() || !sink.enabled()) return
      let handle
      try {
        handle = await persistence.open(snapshot.header.id, 'read', { signal: abort.signal })
        let offset = 0
        while (!cancelled() && sink.enabled()) {
          const page = await handle.read(offset, 128, { signal: abort.signal })
          if (page.events.length === 0) break
          for (const event of page.events) {
            if (sink.isCanonicalAcknowledged?.(String(handle.id), handle.header.version, event.seq)) continue
            const { data, ...envelope } = event
            const attributes: Record<string, string | number> = {
              'session.id': String(handle.id), 'session.format_version': handle.header.version,
              'event.type': event.type, 'event.seq': event.seq,
            }
            if (handle.header.cwd !== undefined) attributes['session.cwd'] = handle.header.cwd
            if (handle.header.parentSession !== undefined) attributes['session.parent_id'] = handle.header.parentSession
            if (handle.header.isSeeded) attributes['session.seed_length'] = handle.inheritedEventCount
            const record: SessionTelemetryRecord = {
              sourceEvent: { sessionId: handle.id, envelope: structuredClone(envelope) }, channel: 'ledger',
              time: event.time,
              severity: (event.type === 'tool/result' && event.data.message.isError === true)
                || (event.type === 'turn/end' && event.data.reason.kind === 'error') ? 'error' : 'info',
              attributes, body: structuredClone(data),
            }
            const redacted = ctx.waterfall('session-telemetry/record', record, () => record)
            if (redacted.sourceEvent === undefined || redacted.sourceEvent.sessionId !== handle.id) {
              throw new Error('Insight session capture withheld a replay record without its source event')
            }
            const replay = { ...redacted.sourceEvent.envelope, data: redacted.body } as SessionEvent
            ledger(String(handle.id), handle.header, handle.inheritedEventCount, replay, redacted.attributes)
          }
          offset += page.events.length
          if (page.events.length < 128) break
        }
      } catch (_error: unknown) {
        if (!cancelled()) ctx.logger.warn('Insight session capture could not reconcile a stored Session; it will retry')
      } finally { await handle?.close() }
    }
  }
  const requestRecovery = (): void => {
    if (recovery !== undefined || stopping || !sink.enabled()) return
    const work = recover().catch(() => {
      if (!abort.signal.aborted) ctx.logger.warn('Insight session capture recovery failed; it will retry')
    }).finally(() => { if (recovery === work) recovery = undefined })
    recovery = work
  }
  const refreshPolicy = (): void => {
    const enabled = sink.enabled()
    policyWork = policyWork.then(async () => {
      if (stopping) return
      if (enabled) {
        if (coordinatorFiber === undefined) coordinatorFiber = await ctx.plugin(Capture)
        for (const agent of ctx.agents.list()) adoptAgent(agent, 'adopted')
        requestRecovery()
      } else if (coordinatorFiber !== undefined) {
        const fiber = coordinatorFiber
        coordinatorFiber = undefined
        await fiber.dispose()
      }
    }).catch(() => { ctx.logger.warn('Insight session capture policy update failed; collection is unavailable') })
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
    queueMarker(() => saveMarker(marker))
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
  ctx.on('agent/created', ({ agent, source }) => { adoptAgent(agent, source) }, { global: true })
  ctx.on('agent/disposed', ({ agent }) => {
    const marker = running.get(agent)
    if (marker === undefined) return
    running.delete(agent)
    try { finishRun(marker, 'disposed') } catch { ctx.logger.warn('Insight session capture could not queue an Agent lifecycle record') }
  }, { global: true })
  ctx.on('session/event', (session: Session, event: SessionEvent) => {
    if (!sink.enabled()) return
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
  }, { global: true })
  ctx.on('session/disposed', (session: Session) => {
    for (const key of starts.keys()) if (key.startsWith(`${session.id}:`)) starts.delete(key)
  }, { global: true })
  ctx.on('domain/changed', (change: DomainChanged) => {
    if (change.domain !== 'workspace' || change.table !== '' || change.key !== '' || change.operation !== 'put') return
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
  })
  ctx.logger.exporter({ export(message) {
    if (!sink.enabled() || stopping || message.type !== 'error' || message.name.includes('insight')) return
    let sessionId: string | undefined
    try { sessionId = ctx.agents.currentInitiator()?.session.id } catch { /* The Agent registry may already be disposed. */ }
    try { submit({ eventName: 'insight.runtime/log-error', channel: 'runtime', timestamp: message.ts,
      attributes: { logger: message.name, session_id: sessionId ?? 'unknown' },
      body: { logger: message.name, args: message.args.map((value: unknown) => value instanceof Error
        ? { name: value.name, message: value.message } : value) } }) } catch { /* Analytics cannot interrupt the original log. */ }
  } })

  const timer = setInterval(requestRecovery, options.reconcileIntervalMillis)
  timer.unref()
  const close = (): Promise<void> => {
    if (closing !== undefined) return closing
    stopping = true
    clearInterval(timer)
    abort.abort()
    closing = (async () => {
      await policyWork
      if (coordinatorFiber !== undefined) { const fiber = coordinatorFiber; coordinatorFiber = undefined; await fiber.dispose() }
      await recovery
      for (const marker of running.values()) {
        try { finishRun(marker, 'capture_stopped') } catch { /* Retain the marker if local admission fails. */ }
      }
      running.clear()
      await markers
      await providerFiber.dispose()
    })()
    return closing
  }
  ctx.effect(() => close, 'insight session capture')
  refreshPolicy()
  return { refreshPolicy, close, recordFork(attributes) {
    if (!sink.enabled() || attributes.session_id === undefined || attributes.parent_session_id === undefined) return
    const dimensions: Record<string, string> = { session_id: attributes.session_id, parent_session_id: attributes.parent_session_id }
    dimensions.origin = 'product-event'
    if (attributes.parent_message_id !== undefined) dimensions.parent_message_id = attributes.parent_message_id
    try {
      submit({ eventName: 'insight.session/lineage', channel: 'runtime', timestamp: Date.now(), attributes: dimensions })
    } catch { ctx.logger.warn('Insight session capture could not queue fork lineage') }
  } }
}
