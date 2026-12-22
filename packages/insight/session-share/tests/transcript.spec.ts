import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { shareMessages } from '../src/host/transcript.ts'

const event = (type: string, data: object, surfaceOp: object | string = 'append'): SessionEvent =>
  ({ type, data, surfaceOp, seq: 0, time: 0 }) as SessionEvent
const human = (text: string) => event('user/message', {
  role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }],
})
const assistant = (text: string, interrupted?: true) => event('assistant/message', {
  turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] }, interrupted,
})

describe('shareMessages', () => {
  it('retains the complete conversation around compaction and omits injected context', () => {
    const checkpoint = event('user/message', {
      source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text: 'hidden summary' }],
    }, { op: 'replace', startSeq: 0, endSeq: 1 })
    expect(shareMessages([human('first'), assistant('reply'), checkpoint,
      event('user/message', { source: { kind: 'other' }, content: [{ type: 'text', text: 'private context' }] }),
      human('second'), assistant('done', true)])).toEqual([
      { role: 'user', text: 'first' }, { role: 'assistant', text: 'reply' },
      { role: 'user', text: 'second' }, { role: 'assistant', text: 'done', interrupted: true },
    ])
  })

  it('exports the chat and omits model-only replacement copies', () => {
    expect(shareMessages([human('old'), event('user/message', {
      source: { kind: 'user' }, content: [{ type: 'text', text: 'new' }],
    }, { op: 'replace', startSeq: 0, endSeq: 0 })])).toEqual([{ role: 'user', text: 'old' }])
  })

  it('blocks known credentials and strips URL credentials and local paths', () => {
    expect(() => shareMessages([human('sk-abcdefghijklmnopqrstuvwxyz123456')])).toThrow()
    expect(() => shareMessages([event('user/message', { source: { kind: 'user' }, content: [
      { type: 'text', text: 'sk-abcdefghijkl' }, { type: 'text', text: 'mnopqrstuvwxyz123456' },
    ] })])).toThrow()
    expect(shareMessages([human('file:///Users/name/private.txt /用户/文档/文件.md C:\\Users\\me\\private.txt')]))
      .toEqual([{ role: 'user', text: '[路径已隐藏] [路径已隐藏] [路径已隐藏]' }])
    expect(shareMessages([human('see https://example.com/a?token=secret and /Users/me/file')]))
      .toEqual([{ role: 'user', text: 'see https://example.com/a and [路径已隐藏]' }])
  })
})
