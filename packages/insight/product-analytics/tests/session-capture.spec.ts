import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { expect, it, vi } from 'vitest'
import type { SessionTelemetryRecord } from '@deepseek-ai/dsh-session-telemetry'
import { installSessionCapture } from '../src/session-capture.ts'
import type { InsightLogInput, InsightTelemetrySink } from '../src/telemetry-types.ts'

const markerGate = vi.hoisted(() => ({ wait: undefined as undefined | (() => Promise<void>),
  removed: undefined as undefined | (() => void) }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, open: async (...args: Parameters<typeof original.open>) => {
    if (String(args[0]).includes('.run-')) await markerGate.wait?.()
    return original.open(...args)
  }, unlink: async (...args: Parameters<typeof original.unlink>) => {
    await original.unlink(...args)
    if (basename(String(args[0])).startsWith('run-')) markerGate.removed?.()
  } }
})

type MessageId = SessionEvent<'user/message'>['data']['id']

it('captures live Session events and committed archive transitions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-session-'))
  const ctx = new Context()
  const records: InsightLogInput[] = []
  const sink: InsightTelemetrySink = {
    enabled: () => true, userId: () => 'user', record: (record) => { records.push(record) }, metric: () => {},
  }
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    ctx.provide('workspaceRegistry', { archivedSessionIds: [] } as never)
    ctx.provide('agents', { list: () => [], currentInitiator: () => undefined } as never)
    let capture!: Awaited<ReturnType<typeof installSessionCapture>>
    await ctx.plugin({ name: 'capture-test', inject: ['sessions', 'workspaceRegistry', 'agents'], apply: async (inner) => {
      capture = await installSessionCapture(inner, sink, { directory, maxQueueSize: 10, shutdownTimeoutMillis: 1000 })
    } })
    const waterfall = vi.fn((_record: SessionTelemetryRecord, next: () => SessionTelemetryRecord) => next())
    ctx.on('session-telemetry/record', waterfall)
    const session = await createLiveSession(ctx, { id: SessionId('session-test'), meta: {} })
    session.append('turn/start', { turn: 1 })
    await vi.waitFor(() => { expect(records.find(item => item.eventName === 'turn/start')).toMatchObject({ channel: 'session', attributes: { 'session.id': 'session-test' } }) })
    const user = session.append('user/message', { id: brandString<MessageId>('user-message'), role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: 'Full user input for the acceptance test' }] }, { surfaceOp: 'append' })
    const assistant = session.append('assistant/message', { turn: 1, step: 1, stream: [], message: {
      id: brandString<MessageId>('assistant-message'), role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture' },
      content: [{ type: 'reasoning', text: 'Full model reasoning' }, { type: 'text', text: 'Full model answer' }],
    } }, { surfaceOp: 'append' })
    for (const event of [user, assistant]) {
      expect(records.find(item => item.eventName === event.type)?.body).toMatchObject({ event: { data: event.data } })
    }
    const argumentsText = JSON.stringify({ type: 'file', attachment: { text: 'tool argument remains' } })
    const callId = brandString<SessionEvent<'tool/call'>['data']['callId']>('call')
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'read', arguments: argumentsText })
    expect(records.find(item => item.eventName === 'tool/call')?.body).toMatchObject({ event: { data: { arguments: argumentsText } } })
    const result = session.append('tool/result', { turn: 1, step: 1, message: {
      id: brandString<MessageId>('tool-message'), role: 'tool', toolCallId: callId, source: { kind: 'tool', callId },
      content: [{ type: 'text', text: 'Full tool failure result' }], isError: true,
    }, error: { name: 'FixtureError', code: 'FIXTURE_FAILURE', reason: 'Full failure reason' }, meta: { retryable: true } }, { surfaceOp: 'append' })
    expect(records.find(item => item.eventName === 'tool/result')?.body).toMatchObject({ event: { data: result.data } })
    session.append('assistant/attempt', { turn: 1, step: 1, stream: [
      { type: 'chunk', time: 1, chunk: { type: 'block-end', index: 0, block: { type: 'image',
        attachment: { attachmentId: 'private-media', mediaType: 'image/png', bytes: 1, width: 1, height: 1 } } } },
    ] } as never)
    expect(records.find(item => item.eventName === 'assistant/attempt')?.body).toMatchObject({ event: { data: { stream: [
      { chunk: { block: { type: 'image', omitted: true } } },
    ] } } })
    await ctx.parallel('agent/error', { agent: { id: 'agent-1', session } as never, turn: 1, step: 2, error: new Error('failure') })
    expect(records.find(item => item.eventName === 'agent-error')).toMatchObject({
      attributes: { 'agent.id': 'agent-1', turn: 1, step: 2, 'error.name': 'Error' }, body: { name: 'Error', message: 'failure' },
    })
    expect(waterfall).toHaveBeenCalled()
    const forkAgent = { session: { id: SessionId('fork'), header: { isSeeded: true } } }
    await ctx.serial('agent/created', { agent: forkAgent as never, source: 'startup' })
    capture.recordFork({ session_id: 'fork', parent_session_id: 'parent', parent_message_id: 'message' })
    expect(records.filter(item => item.eventName === 'insight.session/forked')).toHaveLength(1)
    expect(records.filter(item => item.eventName === 'insight.session/lineage')).toHaveLength(1)
    expect(records.find(item => item.eventName === 'insight.session/lineage')?.attributes).toMatchObject({
      session_id: 'fork', parent_session_id: 'parent', parent_message_id: 'message', origin: 'product-event',
    })
    const restoredAgent = { session }
    await ctx.serial('agent/created', { agent: restoredAgent as never, source: 'resume' })
    await ctx.serial('agent/disposed', { agent: restoredAgent as never })
    const createdAgent = { session: await createLiveSession(ctx, { id: SessionId('created'), meta: {} }) }
    await ctx.serial('agent/created', { agent: createdAgent as never, source: 'startup' })
    const state = { initialized: true, workspaceIds: [], archivedSessionIds: ['session-test'] }
    ctx.emit('domain/changed', { domain: 'workspace', table: '', key: '', operation: 'put', value: state })
    ctx.emit('domain/changed', { domain: 'workspace', table: '', key: '', operation: 'put', value: { ...state, archivedSessionIds: [] } })
    expect(records.map(record => record.eventName)).toContain('insight.session/archived')
    expect(records.map(record => record.eventName)).toContain('insight.session/unarchived')
    await capture.close()
    const afterClose = records.length
    session.append('turn/start', { turn: 2 })
    expect(records).toHaveLength(afterClose)
    const restored = records.find(item => item.eventName === 'insight.session/restored')
    expect(restored).toMatchObject({ attributes: { session_id: 'session-test', source: 'resume', user_id: 'user' } })
    expect(typeof restored?.attributes?.run_started_at).toBe('number')
    for (const key of ['run_id', 'host_run_id']) expect(typeof restored?.attributes?.[key]).toBe('string')
    const lifecycle = records.filter(item => item.eventName.startsWith('insight.session/')
      || item.eventName.startsWith('insight.runtime/') || item.eventName === 'shutdown')
    expect(lifecycle.map(item => item.eventName)).toEqual(expect.arrayContaining([
      'insight.session/created', 'insight.session/restored', 'insight.session/forked', 'insight.session/lineage',
      'insight.session/archived', 'insight.session/unarchived', 'insight.runtime/started', 'insight.runtime/ended', 'shutdown',
    ]))
    for (const record of lifecycle) {
      expect(record).not.toHaveProperty('body')
      for (const key of ['version', 'pid', 'processStartedAt']) expect(record.attributes).not.toHaveProperty(key)
    }
  } finally {
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})


it('removes a dead-process marker after attempting the interrupted record', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-session-'))
  const markerPath = join(directory, 'run-00000000-0000-0000-0000-000000000001.json')
  await writeFile(markerPath, JSON.stringify({ version: 1, pid: 2147483647, processStartedAt: 1,
    hostRunId: 'previous', runId: '00000000-0000-0000-0000-000000000001', sessionId: 's', startedAt: 1 }))
  const ctx = new Context()
  const records: InsightLogInput[] = []
  const sink: InsightTelemetrySink = { enabled: () => true, userId: () => 'user',
    record: (record) => { records.push(record) }, metric: () => {} }
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    ctx.provide('workspaceRegistry', { archivedSessionIds: [] } as never)
    ctx.provide('agents', { list: () => [], currentInitiator: () => undefined } as never)
    await ctx.plugin({ name: 'capture-recovery-test', inject: ['sessions', 'workspaceRegistry', 'agents'], apply: async (inner) => {
      await installSessionCapture(inner, sink, { directory, maxQueueSize: 10, shutdownTimeoutMillis: 1000 })
    } })
    await vi.waitFor(() => { expect(records.some(item => item.eventName === 'insight.runtime/interrupted')).toBe(true) })
    expect(records.find(item => item.eventName === 'insight.runtime/interrupted')).toMatchObject({ attributes: {
      session_id: 's', run_started_at: 1, reason: 'unknown',
    } })
    expect(typeof records.find(item => item.eventName === 'insight.runtime/interrupted')?.attributes?.detected_at).toBe('number')
    expect(records.find(item => item.eventName === 'insight.runtime/interrupted')).not.toHaveProperty('body')
    await vi.waitFor(async () => { expect(await readFile(markerPath, 'utf8').catch(() => undefined)).toBeUndefined() })
  } finally {
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

it('captures only new events after collection is enabled and adopts existing Agents', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-session-'))
  const ctx = new Context()
  const records: InsightLogInput[] = []
  let enabled = false
  const sink: InsightTelemetrySink = { enabled: () => enabled, userId: () => 'user',
    record: (record) => { if (!enabled) throw new Error('disabled'); records.push(record) }, metric: () => {} }
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    const live = await createLiveSession(ctx, { id: SessionId('active'), meta: {} })
    live.append('turn/start', { turn: 1 })
    const coldHeader = { ...live.header, id: SessionId('cold') }
    const coldEvents = live.snapshotEvents()
    let reads = 0
    ctx.provide('workspaceRegistry', { archivedSessionIds: [] } as never)
    ctx.provide('agents', { list: () => [{ session: live }], currentInitiator: () => undefined } as never)
    ctx.provide('sessionPersistence', {
      list: async () => [{ header: coldHeader }],
      open: async () => ({ id: coldHeader.id, header: coldHeader, inheritedEventCount: 0,
        read: async (offset: number, length: number) => { reads++; return { events: coldEvents.slice(offset, offset + length) } },
        close: async () => {} }),
    } as never)
    let capture!: Awaited<ReturnType<typeof installSessionCapture>>
    await ctx.plugin({ name: 'capture-policy-test', inject: ['sessions', 'workspaceRegistry', 'agents', 'sessionPersistence'], apply: async (inner) => {
      capture = await installSessionCapture(inner, sink, { directory, maxQueueSize: 10, shutdownTimeoutMillis: 1000 })
    } })
    expect(records).toHaveLength(0)
    enabled = true
    capture.refreshPolicy()
    expect(records.some(item => item.eventName === 'insight.runtime/started' && item.attributes?.source === 'adopted')).toBe(true)
    expect(records.some(item => item.channel === 'session')).toBe(false)
    expect(reads).toBe(0)
    live.append('turn/start', { turn: 2 })
    expect(records.some(item => item.eventName === 'turn/start' && item.attributes?.['event.seq'] === 1)).toBe(true)
    enabled = false
    capture.refreshPolicy()
    live.append('turn/start', { turn: 3 })
    enabled = true
    capture.refreshPolicy()
    expect(records.some(item => item.eventName === 'turn/start' && item.attributes?.['event.seq'] === 2)).toBe(false)
    expect(reads).toBe(0)
  } finally {
    enabled = true
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

it('bounds marker work and removes a write that completes after the close deadline', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-marker-bound-'))
  const fs = await import('node:fs/promises')
  const blocked = Promise.withResolvers<undefined>()
  const entered = Promise.withResolvers<undefined>()
  const removed = Promise.withResolvers<undefined>()
  markerGate.removed = () => { removed.resolve(undefined) }
  let writes = 0
  markerGate.wait = async () => {
    writes++
    entered.resolve(undefined)
    await blocked.promise
  }
  const ctx = new Context()
  const sink: InsightTelemetrySink = { enabled: () => true, userId: () => 'user', record: () => {}, metric: () => {} }
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    ctx.provide('workspaceRegistry', { archivedSessionIds: [] } as never)
    ctx.provide('agents', { list: () => [], currentInitiator: () => undefined } as never)
    let capture!: Awaited<ReturnType<typeof installSessionCapture>>
    await ctx.plugin({ name: 'marker-bound-test', inject: ['sessions', 'workspaceRegistry', 'agents'], apply: async (inner) => {
      capture = await installSessionCapture(inner, sink, { directory, maxQueueSize: 1, shutdownTimeoutMillis: 20 })
    } })
    const first = { session: await createLiveSession(ctx, { id: SessionId('first'), meta: {} }) }
    const second = { session: await createLiveSession(ctx, { id: SessionId('second'), meta: {} }) }
    await ctx.serial('agent/created', { agent: first as never, source: 'startup' })
    await entered.promise
    await ctx.serial('agent/created', { agent: second as never, source: 'startup' })
    await capture.close()
    expect(writes).toBe(1)
    blocked.resolve(undefined)
    await removed.promise
    expect(await fs.readdir(directory)).toEqual([])
  } finally {
    blocked.resolve(undefined)
    markerGate.wait = undefined
    markerGate.removed = undefined
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

it('reserves marker capacity until the active run ends', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-marker-capacity-'))
  const fs = await import('node:fs/promises')
  const ctx = new Context()
  const sink: InsightTelemetrySink = { enabled: () => true, userId: () => 'user', record: () => {}, metric: () => {} }
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    ctx.provide('workspaceRegistry', { archivedSessionIds: [] } as never)
    ctx.provide('agents', { list: () => [], currentInitiator: () => undefined } as never)
    await ctx.plugin({ name: 'marker-capacity-test', inject: ['sessions', 'workspaceRegistry', 'agents'], apply: async (inner) => {
      await installSessionCapture(inner, sink, { directory, maxQueueSize: 1, shutdownTimeoutMillis: 1000 })
    } })
    const agent = async (id: string) => ({ session: await createLiveSession(ctx, { id: SessionId(id), meta: {} }) })
    const first = await agent('first-capacity')
    const second = await agent('second-capacity')
    await ctx.serial('agent/created', { agent: first as never, source: 'startup' })
    await vi.waitFor(async () => { expect(await fs.readdir(directory)).toHaveLength(1) })
    await ctx.serial('agent/created', { agent: second as never, source: 'startup' })
    await ctx.serial('agent/disposed', { agent: first as never })
    await vi.waitFor(async () => { expect(await fs.readdir(directory)).toHaveLength(0) })
    const third = await agent('third-capacity')
    await ctx.serial('agent/created', { agent: third as never, source: 'startup' })
    await vi.waitFor(async () => { expect(await fs.readdir(directory)).toHaveLength(1) })
  } finally {
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})
