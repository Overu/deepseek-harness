/** Check which native events a selected turn contributes to the shared ZIP. */
import { readFile } from 'node:fs/promises'
import { SessionId } from '@deepseek-ai/dsh-session'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { shareTurn } from '../src/host/selection.ts'
import { checkExport } from '../src/host/transcript.ts'
import { readArchive } from '../src/viewer/archive.ts'

const signal = new AbortController().signal

async function recordedTurn(path = 'web/code-language') {
  const fixture = await readFile(new URL(`../../../../snapshots/${path}/session.v4.jsonl`, import.meta.url), 'utf8')
  const rows = fixture.trimEnd().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
  const header = { ...rows[0], id: 'shared' }
  const events = rows.slice(1).map((row, seq) => ({ ...row, seq, time: seq }))
  const log = [header, ...events].map(row => JSON.stringify(row)).join('\n') + '\n'
  const bytes = zipSync({ 'session.v4.jsonl': strToU8(log) })
  const archive = await readArchive(bytes, signal)
  return archive.events.slice(archive.events.findIndex(event => event.type === 'turn/start'))
}

describe('Selected conversation turns', () => {
  it('preserves intermediate replies, streams, reasoning and tool data, omitting injected context and titles', async () => {
    const source = await recordedTurn()
    const turn = shareTurn(source)
    expect(turn?.row.response).toBe('Read all three files.')
    expect(turn?.row.features).toEqual([])
    expect(turn?.events.map(event => event.type)).toEqual([
      'turn/start', 'step/start', 'user/message', 'assistant/message',
      'tool/call', 'tool/call', 'tool/call', 'tool/result', 'tool/result', 'tool/result',
      'step/end', 'step/start', 'assistant/message', 'step/end', 'turn/end',
    ])
    const process = (event: typeof source[number]) =>
      event.type === 'assistant/message' || event.type === 'tool/call' || event.type === 'tool/result'
    expect(turn?.events.filter(process)).toEqual(source.filter(process))
  })

  it.each([
    { path: 'session/empty-response-retry-current', types: ['llm/retry', 'llm/retry-started'] },
    { path: 'session/repeat-tool-reminder-ptc', types: ['tool/ptc-dispatch-start', 'todo/write', 'tool/ptc-dispatch'] },
  ])('keeps the native process records for $path', async ({ path, types }) => {
    const source = await recordedTurn(path)
    const records = source.filter(event => types.includes(event.type))
    expect(new Set(records.map(event => event.type))).toEqual(new Set(types))
    expect(shareTurn(source)?.events.filter(event => types.includes(event.type))).toEqual(records)
  })

  it('stops at turn end and rejects a stale outline offset', async () => {
    const source = await recordedTurn()
    expect(shareTurn([...source, ...source.slice(1)])).toEqual(shareTurn(source))
    expect(shareTurn(source.slice(0, 1))).toBeUndefined()
    expect(() => shareTurn(source.slice(1))).toThrow(expect.objectContaining({ reason: 'changed' }))
  })

  it('refuses to publish a selection when the ZIP writer reports missing files', async () => {
    const bytes = zipSync({ 'attachments-missing.txt': strToU8('unavailable.txt') })
    await expect(checkExport(bytes, SessionId('shared'), new Map(), signal, true))
      .rejects.toMatchObject({ reason: 'missing_attachment' })
  })
})
