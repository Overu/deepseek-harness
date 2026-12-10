/** Credential-only redaction applied before analytics reaches disk or the collector. */

const CREDENTIAL_KEYS = new Set([
  'token', 'apikey', 'authorization', 'proxyauthorization',
  'password', 'passwd', 'secret', 'privatekey', 'cookie', 'setcookie', 'credential',
  'credentials', 'signature', 'xosssignature', 'xamzsignature', 'xamzcredential',
  'xgoogsignature', 'xgoogcredential',
])
const NON_CREDENTIAL_TOKEN_KEYS = new Set(['pagetoken', 'nextpagetoken', 'nexttoken', 'firsttoken', 'continuationtoken'])
const REDACTED = '[REDACTED]'

function credentialKey(key: string): boolean {
  const normalized = key.replace(/[-_]/gu, '').toLowerCase()
  if (CREDENTIAL_KEYS.has(normalized)) return true
  if (normalized.endsWith('token') && !NON_CREDENTIAL_TOKEN_KEYS.has(normalized)) return true
  return normalized.endsWith('apikey') || normalized.endsWith('secretaccesskey')
    || normalized.endsWith('secretkey') || normalized.endsWith('accesskey')
    || normalized.endsWith('accesskeyid') || normalized.endsWith('privatekey')
    || normalized.endsWith('signingkey') || normalized.endsWith('password')
    || normalized.endsWith('passwd') || normalized.endsWith('secret')
}

function plain(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

// Keep the number and timestamps of stream members while replacing only credential spans.
function redactParts(parts: readonly string[]): string[] {
  const text = parts.join('')
  const spans: { start: number; end: number }[] = []
  const mark = (start: number, length: number) => { if (length) spans.push({ start, end: start + length }) }
  for (const match of text.matchAll(/\b(?:Bearer|Basic)\s+([A-Z0-9._~+\/-]+=*)/giu)) {
    const secret = match[1] as string
    if (match[0].toLowerCase().startsWith('basic') && !Buffer.from(secret, 'base64').toString().includes(':')) continue
    mark(match.index + match[0].lastIndexOf(secret), secret.length)
  }
  for (const match of text.matchAll(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gu)) {
    mark(match.index, match[0].length)
  }
  for (const match of text.matchAll(/(?:(["'])([A-Za-z][A-Za-z0-9_-]*)\1|\b([A-Za-z][A-Za-z0-9_-]*))\s*[:=]\s*(["'])/gu)) {
    const key = match[2] ?? match[3]
    if (key === undefined || !credentialKey(key)) continue
    const start = match.index + match[0].length
    let end = start
    while (end < text.length && text[end] !== match[4]) { end += text[end] === '\\' ? 2 : 1 }
    mark(start, Math.min(end, text.length) - start)
  }
  for (const match of text.matchAll(/[?&]([^\s?#&=]+)=([^\s&#]*)/gu)) {
    const key = match[1] as string; const value = match[2] as string
    try { if (credentialKey(decodeURIComponent(key))) mark(match.index + match[0].length - value.length, value.length) }
    catch (_error) { /* Invalid URL escaping remains ordinary content. */ }
  }
  for (const match of text.matchAll(/\b([A-Za-z][A-Za-z0-9_-]*)\s*=\s*([^\s,;&"']+)/gu)) {
    const key = match[1] as string; const value = match[2] as string
    if (credentialKey(key)) mark(match.index + match[0].length - value.length, value.length)
  }
  for (const match of text.matchAll(/\b([A-Za-z][A-Za-z0-9_-]*)\s*:\s*([^\s"',;}]+)/gu)) {
    const key = match[1] as string; const value = match[2] as string
    if (credentialKey(key)) mark(match.index + match[0].length - value.length, value.length)
  }
  spans.sort((left, right) => left.start - right.start || right.end - left.end)
  const merged: typeof spans = []
  for (const span of spans) {
    const previous = merged.at(-1)
    if (previous && span.start < previous.end) previous.end = Math.max(previous.end, span.end)
    else merged.push({ ...span })
  }
  let offset = 0
  return parts.map((part) => {
    const start = offset; offset += part.length
    let result = ''; let cursor = start
    for (const span of merged) {
      if (span.end <= start || span.start >= offset) continue
      result += text.slice(cursor, Math.max(cursor, span.start))
      if (span.start >= start) result += REDACTED
      cursor = Math.min(offset, span.end)
    }
    return result + text.slice(cursor, offset)
  })
}

function redactStreamArray(input: readonly unknown[]): unknown[] {
  if (input.every((item): item is string => typeof item === 'string')) return redactParts(input)
  const copies = input.map(item => plain(item) ? { ...item } : item)
  const groups = new Map<string, { object: Record<string, unknown>; key: string; index?: number; text: string }[]>()
  for (const item of copies) {
    if (!plain(item)) continue
    const raw = item.type === 'chunk' && plain(item.chunk) ? { ...item.chunk } : item
    if (raw !== item) item.chunk = raw
    const type = String(raw.type)
    const key = type === 'text-chunks' || type === 'reasoning-chunks' ? 'texts'
      : type === 'tool-call-chunks' ? 'args' : type === 'tool-call-delta' ? 'argumentsDelta'
        : type === 'text-delta' || type === 'reasoning-delta' ? 'text' : undefined
    if (!key) continue
    const groupKey = `${type.replace(/-(?:chunks|delta)$/u, '')}:${JSON.stringify(raw.index)}:${JSON.stringify(raw.id ?? '')}`
    let group = groups.get(groupKey)
    if (!group) { group = []; groups.set(groupKey, group) }
    const value = raw[key]
    if (typeof value === 'string') group.push({ object: raw, key, text: value })
    else if (Array.isArray(value)) {
      const parts = Array.from<unknown>(value)
      raw[key] = parts
      parts.forEach((text, index) => { if (typeof text === 'string') group.push({ object: raw, key, index, text }) })
    }
  }
  for (const group of groups.values()) {
    const parts = redactParts(group.map(member => member.text))
    group.forEach((member, index) => {
      if (member.index === undefined) member.object[member.key] = parts[index]
      else { const array = member.object[member.key]; if (Array.isArray(array)) array[member.index] = parts[index] }
    })
  }
  return copies
}

/**
 * Redact credential fields, serialized JSON arguments and credentials embedded in text.
 * Ordinary message content and token-accounting fields remain present. Cycles fail explicitly.
 * @param value - caller-owned JSON payload or structured error.
 * @returns a detached credential-redacted copy.
 */
export function redactInsightTelemetry(value: unknown): unknown {
  const ancestors = new Set<object>()
  const visit = (input: unknown): unknown => {
    if (typeof input === 'string') return redactText(input, visit)
    if (input === null || typeof input === 'boolean' || typeof input === 'number') return input
    if (input === undefined) return undefined
    if (typeof input !== 'object') throw new TypeError('Insight telemetry requires JSON-compatible values')
    if (ancestors.has(input)) throw new TypeError('Insight telemetry cannot serialize a cyclic value')
    ancestors.add(input)
    try {
      if (input instanceof Date) return input.toISOString()
      if (input instanceof Error) {
        const error: Record<string, unknown> = { name: input.name, message: input.message }
        if (input.stack !== undefined) error.stack = input.stack
        if (input.cause !== undefined) error.cause = input.cause
        for (const [key, entry] of Object.entries(input)) error[key] = entry
        return visit(error)
      }
      if (Array.isArray(input)) return redactStreamArray(input).map(visit)
      const result: Record<string, unknown> = {}
      for (const [key, entry] of Object.entries(input)) result[key] = credentialKey(key) ? REDACTED : visit(entry)
      return result
    } finally { ancestors.delete(input) }
  }
  return visit(value)
}

function redactText(text: string, visit: (value: unknown) => unknown): string {
  const trimmed = text.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch (_error) {
      // Prose and incomplete JSON retain their text and receive inline credential redaction below.
    }
    if (parsed !== undefined) return JSON.stringify(visit(parsed))
  }
  return redactParts([text])[0] as string
}
