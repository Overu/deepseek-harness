/** Account-local Session history queries. */
import { describe, expect, it } from 'vitest'
import { InsightHistoryQuery } from '../src/query.ts'

function parseJson(value: string): unknown {
  const parsed: unknown = JSON.parse(value)
  return parsed
}

function fixture(userId: string | undefined = 'account') {
  const events = [
    { seq: 0, time: 1, type: 'turn/start', data: { turn: 0 } },
    { seq: 1, time: 2, type: 'user/message', data: { id: 'old', source: { kind: 'user' } } },
    { seq: 2, time: 3, type: 'turn/end', data: { turn: 0, reason: { kind: 'completed' } } },
    { seq: 3, time: 4, type: 'turn/start', data: { turn: 1 } },
    { seq: 4, time: 5, type: 'user/message', data: { id: 'inject', source: { kind: 'skill' } } },
    { seq: 5, time: 6, type: 'user/message', data: { id: 'one', source: { kind: 'user' }, content: [{ type: 'image', attachment: { id: 'private' } }, { type: 'text', text: 'Bearer abc123' }] } },
    { seq: 6, time: 7, type: 'user/message', data: { id: 'two', source: { kind: 'user' } } },
    { seq: 7, time: 8, type: 'assistant/attempt', data: { step: 0, stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'error', failure: { message: 'failed' } } } }] } },
    { seq: 8, time: 9, type: 'tool/result', data: { message: { isError: true }, error: { code: 'bad' } } },
    { seq: 9, time: 10, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const header = { id: 's1', createdAt: 1 }
  const query = {
    listSessions: async () => [{ header, live: true, persisted: true }],
    observeSession: async () => ({ header, events, inheritedEventCount: 3, [Symbol.dispose]() {} }),
    readSession: async () => ({ session: header, events, inheritedEventCount: 3 }),
    readSurface: async () => ({ session: header, events: [events[5]], capturedThroughSeq: 9, inheritedEventCount: 3 }),
  }
  return new InsightHistoryQuery(query as never, userId, 2, async () => [
    { eventName: 'insight.runtime/log-error', channel: 'runtime', timestamp: 11, body: { authorization: 'secret' } },
  ])
}

describe('Insight history queries', () => {
  it('counts human turns once, excluding inherited and injected messages', async () => {
    const result = await fixture().recentSessions(0)
    expect(result.items).toMatchObject([{ sessionId: 's1', questionTurns: 1 }])
  })

  it('requires the Host account and rejects changed or missing pagination cursors', async () => {
    await expect(fixture('').recentSessions(0)).rejects.toThrow('account identity')
    await expect(fixture().sessionPage('s1', 'raw', 2)).rejects.toThrow('requires the captured cursor')
    await expect(fixture().sessionPage('s1', 'raw', 2, 8)).rejects.toThrow('snapshot changed')
  })

  it('uses the canonical surface, redacts credentials and omits attachments', async () => {
    const page = await fixture().sessionPage('s1', 'surface')
    expect(page.capturedThroughSeq).toBe(9)
    expect(page.items.map(parseJson)).toMatchObject([{ data: { content: [{ type: 'image', omitted: true }, { text: 'Bearer [REDACTED]' }] } }])
    expect(JSON.stringify(page)).not.toContain('private')
  })

  it('retains failed retries and tool errors even when the turn succeeded', async () => {
    const first = await fixture().sessionErrors('s1')
    expect(first.items.map(item => item.source)).toEqual(['session', 'session'])
    expect(first.nextOffset).toBe(2)
    const next = await fixture().sessionErrors('s1', undefined, first.nextOffset)
    expect(next.items[0]?.source).toBe('runtime')
    expect(next.items.map(item => parseJson(item.event))).toMatchObject([{ body: { authorization: '[REDACTED]' } }])
  })

  it('finds failed attempts and tool errors when filtering by the active turn', async () => {
    const selected = await fixture().sessionErrors('s1', 1)
    expect(selected.items.map(item => item.source)).toEqual(['session', 'session'])
    expect(selected.items.map(item => parseJson(item.event))).toMatchObject([{ type: 'assistant/attempt' }, { type: 'tool/result' }])
    expect((await fixture().sessionErrors('s1', 0)).items).toHaveLength(0)
  })

  it('tracks an inherited turn start without returning inherited errors', async () => {
    const events = [
      { seq: 0, time: 1, type: 'turn/start', data: { turn: 7 } },
      { seq: 1, time: 2, type: 'tool/result', data: { message: { isError: true } } },
      { seq: 2, time: 3, type: 'tool/result', data: { message: { isError: true } } },
      { seq: 3, time: 4, type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } },
    ]
    const service = new InsightHistoryQuery({ readSession: async () => ({ events, inheritedEventCount: 2 }) } as never, 'account', 10)
    const result = await service.sessionErrors('s1', 7)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({ time: 3 })
  })

  it('preserves tool parameter objects that resemble file content', async () => {
    const event = { seq: 0, time: 1, type: 'tool/call', data: { arguments: { type: 'file', attachment: { description: 'tool parameter' } } } }
    const service = new InsightHistoryQuery({ readSession: async () => ({ events: [event], inheritedEventCount: 0 }) } as never, 'account', 10)
    expect((await service.sessionPage('s1', 'raw')).items.map(parseJson)).toMatchObject([{ data: { arguments: { attachment: { description: 'tool parameter' } } } }])
  })

  it('includes failed or killed job outcomes even without an error message', async () => {
    const events = [
      { seq: 0, time: 1, type: 'turn/start', data: { turn: 2 } },
      { seq: 1, time: 2, type: 'job/settled', data: { status: 'failed' } },
      { seq: 2, time: 3, type: 'job/settled', data: { status: 'killed' } },
      { seq: 3, time: 4, type: 'job/settled', data: { status: 'completed' } },
      { seq: 4, time: 5, type: 'subagent/catalog', data: {} },
      { seq: 5, time: 6, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
    ]
    const service = new InsightHistoryQuery({ readSession: async () => ({ events, inheritedEventCount: 0 }) } as never, 'account', 10)
    const result = await service.sessionErrors('s1')
    expect(result.items.map(item => parseJson(item.event))).toMatchObject([{ data: { status: 'failed' } }, { data: { status: 'killed' } }])
    expect(result.incomplete).toContain('related-child-sessions-not-expanded')
  })

  it('associates job errors with their creating tool turn rather than the settlement turn', async () => {
    const events = [
      { seq: 0, time: 1, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, time: 2, type: 'tool/call', data: { turn: 1, callId: 'root' } },
      { seq: 2, time: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      { seq: 3, time: 4, type: 'turn/start', data: { turn: 2 } },
      { seq: 4, time: 5, type: 'job/settled', data: { status: 'failed', toolCall: { rootCallId: 'root', callId: 'nested' } } },
      { seq: 5, time: 6, type: 'job/settled', data: { status: 'failed' } },
      { seq: 6, time: 7, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
      { seq: 7, time: 8, type: 'job/settled', data: { status: 'killed', toolCall: { rootCallId: 'root', callId: 'nested' } } },
    ]
    const service = new InsightHistoryQuery({ readSession: async () => ({ events, inheritedEventCount: 0 }) } as never, 'account', 10)
    const first = await service.sessionErrors('s1', 1)
    expect(first.items.map(item => item.time)).toEqual([5, 8])
    expect(first.incomplete).toContain('job-turn-unknown')
    const second = await service.sessionErrors('s1', 2)
    expect(second.items).toHaveLength(0)
    expect(second.incomplete).toContain('job-turn-unknown')
    expect((await service.sessionErrors('s1')).items).toHaveLength(3)
  })

  it('omits media in stream block-end events and surfaces runtime history incompleteness', async () => {
    const events = [
      { seq: 0, time: 1, type: 'assistant/attempt', data: { step: 0, stream: [
        { type: 'chunk', time: 1, chunk: { type: 'block-end', index: 0, block: { type: 'image', url: 'https://private/img.png' } } },
        { type: 'chunk', time: 2, chunk: { type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } } },
      ] } },
    ]
    const service = new InsightHistoryQuery({ readSession: async () => ({ events, inheritedEventCount: 0 }) } as never,
      'account', 10, async () => [], () => true)
    const result = await service.sessionErrors('s1')
    expect(result.incomplete).toContain('runtime-history-incomplete')
    expect(result.incomplete).toContain('runtime-history-memory-only')
    expect(result.incomplete).toContain('runtime-history-retention-limited')
    expect(result.items[0]?.event).not.toContain('https://private/img.png')
    expect(parseJson(result.items[0]!.event)).toMatchObject({ data: { stream: [{ chunk: { block: { type: 'image', omitted: true } } }, {}] } })
  })
})
