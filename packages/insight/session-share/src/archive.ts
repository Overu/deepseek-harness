/** Read DSH streaming ZIPs using central directory sizes, including entries with data descriptors. */
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { ShareFailure } from './host/failure.ts'

/** Maximum ZIP size before adding the OSS encryption envelope. */
export const MAX_ARCHIVE = 64 * 1024 * 1024
/** Maximum expanded size of all archive entries. */
export const MAX_OUTPUT = 128 * 1024 * 1024
/** Maximum number of logs and attachments in a shared ZIP. */
export const MAX_FILES = 4096
/** Maximum event count across all shared logs. */
export const MAX_EVENTS = 100_000
const decoder = new TextDecoder('utf-8', { fatal: true })

interface Entry {
  name: string
  offset: number
  start: number
  compressed: number
  size: number
  crc: number
  method: number
}

interface SessionLog {
  header: { id: string; cwd?: string }
  events: SessionEvent[]
}

function invalid(): never {
  throw new ShareFailure('invalid')
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (-(crc & 1) & 0xedb88320)
  }
  return (crc ^ 0xffffffff) >>> 0
}

interface ArchiveChecks {
  event(event: SessionEvent, index: number): void
  entry?(name: string, content: Uint8Array): void
}

function parseLog(bytes: Uint8Array, budget: { events: number }, checks: ArchiveChecks): SessionLog {
  const log = decoder.decode(bytes)
  const first = log.indexOf('\n')
  if (first < 0 || !log.endsWith('\n')) invalid()
  const header: unknown = JSON.parse(log.slice(0, first))
  if (!header || typeof header !== 'object' || !('type' in header) || header.type !== 'session'
    || !('version' in header) || header.version !== 4 || !('id' in header) || typeof header.id !== 'string' || !header.id) invalid()
  const cwd = 'cwd' in header ? header.cwd : undefined
  if (cwd !== undefined && typeof cwd !== 'string') invalid()
  const events: SessionEvent[] = []
  for (let start = first + 1; start < log.length;) {
    if (++budget.events > MAX_EVENTS) throw new ShareFailure('too_large')
    const end = log.indexOf('\n', start)
    const event = JSON.parse(log.slice(start, end)) as SessionEvent
    checks.event(event, events.length)
    events.push(event)
    start = end + 1
  }
  return { header: { id: header.id, ...cwd === undefined ? {} : { cwd } }, events }
}

// DSH writes single-disk ZIP32 entries. Reject ambiguous names, overlapping data and ZIP64.
function directory(bytes: Uint8Array): Entry[] {
  if (bytes.length > MAX_ARCHIVE) throw new ShareFailure('too_large')
  if (bytes.length < 22) invalid()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (offset: number) => view.getUint16(offset, true)
  const u32 = (offset: number) => view.getUint32(offset, true)
  const end = bytes.length - 22
  if (u32(end) !== 0x06054b50 || u16(end + 20) !== 0) invalid()
  const count = u16(end + 10)
  if (count > MAX_FILES) throw new ShareFailure('too_large')
  const central = u32(end + 16)
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count || central + u32(end + 12) !== end) invalid()
  const entries: Entry[] = []
  const names = new Set<string>()
  let pos = central
  let total = 0
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) invalid()
    const flags = u16(pos + 8)
    const method = u16(pos + 10)
    const crc = u32(pos + 16)
    const compressed = u32(pos + 20)
    const size = u32(pos + 24)
    const offset = u32(pos + 42)
    const nameEnd = pos + 46 + u16(pos + 28)
    const next = nameEnd + u16(pos + 30) + u16(pos + 32)
    if (next > end || flags & 1 || ![0, 8].includes(method) || u16(pos + 34)) invalid()
    const name = decoder.decode(bytes.subarray(pos + 46, nameEnd))
    if (name.includes('\\') || name.replace(/\/$/u, '').split('/').some(part => !part || part === '.' || part === '..')
      || /[\u0000-\u001f\u007f]/u.test(name) || names.has(name)) invalid()
    names.add(name)
    total += size
    if (total > MAX_OUTPUT) throw new ShareFailure('too_large')
    if (offset + 30 > central || u32(offset) !== 0x04034b50
      || u16(offset + 6) !== flags || u16(offset + 8) !== method) invalid()
    const localNameEnd = offset + 30 + u16(offset + 26)
    const start = localNameEnd + u16(offset + 28)
    if (start + compressed > central || decoder.decode(bytes.subarray(offset + 30, localNameEnd)) !== name) invalid()
    entries.push({ name, start, compressed, size, crc, method, offset })
    pos = next
  }
  if (pos !== end) invalid()
  entries.sort((a, b) => a.offset - b.offset)
  let previousEnd = 0
  for (const entry of entries) {
    if (entry.offset < previousEnd) invalid()
    previousEnd = entry.start + entry.compressed
  }
  return entries
}

async function extract(bytes: Uint8Array<ArrayBuffer>, entry: Entry, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const compressed = bytes.subarray(entry.start, entry.start + entry.compressed)
  if (entry.method === 0) {
    if (compressed.length !== entry.size || crc32(compressed) !== entry.crc) invalid()
    return compressed
  }
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'), { signal })
  const reader = stream.getReader()
  const content = new Uint8Array(entry.size)
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (length + value.length > entry.size) invalid()
      content.set(value, length)
      length += value.length
    }
  } finally {
    await reader.cancel()
  }
  if (length !== entry.size || crc32(content) !== entry.crc) invalid()
  return content
}

/**
 * Read Session logs and raster images. Other files are extracted only for publication checks.
 * @param bytes - Local ZIP or authenticated plaintext.
 * @param signal - Lifetime of the current selection.
 * @param checks - Event checks and optional inspection of all exported entries.
 * @returns The root log, subagent logs and attachment images indexed by id.
 */
export async function readSessionArchive(bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal, checks: ArchiveChecks) {
  signal.throwIfAborted()
  const images = new Map<string, Blob>()
  const subagents = new Map<string, SessionLog>()
  const budget = { events: 0 }
  let root: SessionLog | undefined
  for (const entry of directory(bytes)) {
    signal.throwIfAborted()
    const isRoot = entry.name === 'session.v4.jsonl'
    const isChild = /^subagents\/[^/]+\/session\.v4\.jsonl$/u.test(entry.name)
    const image = /^media\/([^/]+)\.(png|jpg|jpeg|webp|gif)$/u.exec(entry.name)
    if (!isRoot && !isChild && !image && !checks.entry) continue
    const content = await extract(bytes, entry, signal)
    checks.entry?.(entry.name, content)
    if (isRoot) {
      root = parseLog(content, budget, checks)
    } else if (isChild) {
      const child = parseLog(content, budget, checks)
      if (subagents.has(child.header.id)) invalid()
      subagents.set(child.header.id, child)
    } else if (image) {
      const id = image[1]
      if (!id || images.has(id)) invalid()
      const type = image[2] === 'jpg' ? 'jpeg' : image[2]
      images.set(id, new Blob([content], { type: `image/${type}` }))
    }
  }
  if (!root || subagents.has(root.header.id)) invalid()
  return { ...root, images, subagents }
}
