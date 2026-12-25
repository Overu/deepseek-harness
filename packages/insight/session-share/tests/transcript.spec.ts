import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { checkExport } from '../src/host/transcript.ts'
import { readBytes } from '../src/host/read-bytes.ts'

const root = SessionId('root')
const child = SessionId('child')
const signal = new AbortController().signal
const counts = new Map([[root, 1], [child, 1]])
const message = (...text: string[]) => ({
  type: 'user/message', surfaceOp: 'append',
  data: { role: 'user', source: { kind: 'user' }, content: text.map(text => ({ type: 'text', text })) },
})
function log(id: string, ...events: object[]) {
  const rows = [{ type: 'session', version: 4, id }, ...events.map((event, seq) => ({ ...event, seq, time: 0 }))]
  return strToU8(rows.map(row => JSON.stringify(row)).join('\n') + '\n')
}
const files = {
  'session.v4.jsonl': log(root, message('Read the attached file.')),
  'subagents/child/session.v4.jsonl': log(child, { type: 'tool/result', data: { output: 'done' } }),
  'files/aa/aa/example.txt': strToU8('document'),
}

describe('Session ZIP publication checks', () => {
  it('accepts the confirmed root, child log and files without changing the ZIP', async () => {
    const bytes = zipSync(files)
    const copy = bytes.slice()
    await checkExport(bytes, root, counts, signal)
    expect(bytes).toEqual(copy)
  })

  it('rejects changed membership, log lengths and root identity', async () => {
    for (const archive of [
      { 'session.v4.jsonl': files['session.v4.jsonl'] },
      { ...files, 'session.v4.jsonl': log(root, message('a'), message('b')) },
      { ...files, 'session.v4.jsonl': log('other', message('a')) },
      { ...files, 'subagents/child/session.v4.jsonl': log(child, message('a'), message('b')) },
      { ...files, 'subagents/child/session.v4.jsonl': log('other', message('a')) },
    ]) await expect(checkExport(zipSync(archive), root, counts, signal)).rejects.toMatchObject({ reason: 'changed' })
  })

  it('rejects a session without a visible conversation', async () => {
    await expect(checkExport(zipSync({ 'session.v4.jsonl': log(root) }), root, new Map([[root, 0]]), signal))
      .rejects.toMatchObject({ reason: 'empty' })
  })

  it('blocks credentials across text blocks, in tool output, and in attachments', async () => {
    const secret = 'sk-' + 'x'.repeat(30)
    for (const patch of [
      { 'session.v4.jsonl': log(root, message(secret.slice(0, 12), secret.slice(12))) },
      { 'subagents/child/session.v4.jsonl': log(child, { type: 'tool/result', data: { output: secret } }) },
      { 'files/aa/aa/example.txt': strToU8('Bearer ' + 'x'.repeat(32)) },
    ]) await expect(checkExport(zipSync({ ...files, ...patch }), root, counts, signal))
      .rejects.toMatchObject({ reason: 'sensitive' })
  })

  it('cancels the producer when a streaming export exceeds its byte limit', async () => {
    let cancelled = false
    const response = new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(10)) },
      cancel() { cancelled = true },
    }))
    await expect(readBytes(response, 15, 'too_large')).rejects.toMatchObject({ reason: 'too_large' })
    expect(cancelled).toBe(true)
  })
})
