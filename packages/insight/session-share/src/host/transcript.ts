/** Select human-visible messages from a complete session observation. */
import { isAppendSurfaceEvent, type SessionEvent } from '@deepseek-ai/dsh-session'
import { ShareFailure } from './failure.ts'

/** The only message fields accepted by the snapshot encoder. */
export interface ShareMessage {
  role: 'user' | 'assistant'
  text: string
  interrupted?: true
}

const privateKey = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/u
const accessKey = /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16}|LTAI[A-Za-z0-9]{16,})/u
const bearer = /\bBearer\s+[a-z0-9._~+/-]{20,}/iu

function clean(text: string): string {
  if (privateKey.test(text) || accessKey.test(text) || bearer.test(text)) throw new ShareFailure('sensitive')
  return text
    .replace(/\bfile:\/[^\s<>()]+/giu, '[路径已隐藏]')
    .replace(/\bhttps?:\/\/[^\s<>()]+/giu, (url) => {
      try {
        const parsed = new URL(url)
        if (parsed.search || parsed.hash || parsed.username || parsed.password) {
          parsed.username = ''
          parsed.password = ''
          parsed.search = ''
          parsed.hash = ''
          return parsed.toString()
        }
      } catch {
        throw new ShareFailure('invalid')
      }
      return url
    })
    .replace(/(?<![:/A-Za-z0-9])(?:\/[\p{L}\p{N}._-]+){2,}|\b[A-Za-z]:\\(?:[^\s\\]+\\)+[^\s\\]*/gu, '[路径已隐藏]')
}

/**
 * Select messages from a complete session observation.
 * @param events - Complete logical session events in log order.
 * @returns Visible human and assistant text in order.
 * @throws ShareFailure when text is empty, sensitive or contains an unsupported input.
 */
export function shareMessages(events: readonly SessionEvent[]): ShareMessage[] {
  const result: ShareMessage[] = []
  for (const event of events) {
    if (!isAppendSurfaceEvent(event)) continue
    if (event.type === 'user/message') {
      if (event.data.source.kind !== 'user') continue
      const text = event.data.content.map((block) => {
        if (block.type === 'text') return block.text
        if (block.type === 'image') return '[图片未分享]'
        if (block.type === 'file') return '[附件未分享]'
        throw new ShareFailure('invalid')
      }).join('')
      if (text.trim()) result.push({ role: 'user', text: clean(text) })
    }
    if (event.type === 'assistant/message') {
      const text = event.data.message.content.map((block) => {
        if (block.type === 'text') return block.text
        if (block.type === 'image') return '[图片未分享]'
        return ''
      }).join('')
      if (text.trim()) result.push({ role: 'assistant', text: clean(text), ...event.data.interrupted ? { interrupted: true } : {} })
    }
  }
  if (!result.length) throw new ShareFailure('empty')
  return result
}
