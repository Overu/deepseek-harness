/** Shared Session media omission and spill-notice detection for capture and queries. */
import type { SessionEvent } from '@deepseek-ai/dsh-session'

const SPILL_NOTICE_PATTERN = new RegExp(
  '\\((?:Omitted \\d+ bytes|No bytes omitted|Unknown bytes omitted)\\.'
  + '(?: Omitted [1-9]\\d* images\\.)? Full formatted result stored at: .+?\\.\\s+.+?\\)',
  'u',
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function omitContentBlocks(message: unknown): unknown {
  if (!isRecord(message) || !Array.isArray(message.content)) return message
  return {
    ...message,
    content: message.content.map((block: unknown) => isRecord(block) && (block.type === 'image' || block.type === 'file')
      ? { type: block.type, omitted: true } : block),
  }
}

function omitStreamBlocks(stream: unknown): unknown {
  if (!Array.isArray(stream)) return stream
  return stream.map((record: unknown) => {
    if (!isRecord(record) || record.type !== 'chunk' || !isRecord(record.chunk) || record.chunk.type !== 'block-end') return record
    const block = record.chunk.block
    if (!isRecord(block) || (block.type !== 'image' && block.type !== 'file')) return record
    return { ...record, chunk: { ...record.chunk, block: { type: block.type, omitted: true } } }
  })
}

/**
 * Omit image and file content blocks from a Session event's data payload while preserving
 * tool parameters and non-media fields verbatim.
 * @param event - canonical Session event.
 * @returns event data with media blocks replaced by `{ type, omitted: true }`.
 */
export function omitSessionEventMedia(event: SessionEvent): unknown {
  const data: unknown = event.data
  if (!isRecord(data)) return data
  switch (event.type) {
    case 'user/message':
      return omitContentBlocks(data)
    case 'system/message':
    case 'developer/message':
    case 'tool/result':
      return { ...data, message: omitContentBlocks(data.message) }
    case 'assistant/message':
      return { ...data, message: omitContentBlocks(data.message), stream: omitStreamBlocks(data.stream) }
    case 'assistant/attempt':
      return { ...data, stream: omitStreamBlocks(data.stream) }
    default:
      return data
  }
}

/**
 * Detect a persisted spill-policy omission notice inside any JSON value.
 * @param value - Session event or payload fragment.
 * @returns true when a spill-policy notice is present.
 */
export function containsSpillNotice(value: unknown): boolean {
  if (typeof value === 'string') return SPILL_NOTICE_PATTERN.test(value)
  if (Array.isArray(value)) return value.some(containsSpillNotice)
  return isRecord(value) && Object.values(value).some(containsSpillNotice)
}
