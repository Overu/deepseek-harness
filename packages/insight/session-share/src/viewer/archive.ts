/** Validate untrusted local files and decrypted archives before rendering them. */
import { validateSeedEvent } from '@deepseek-ai/dsh-session/src/validation.ts'
import { readSessionArchive } from '../archive.ts'

export { MAX_ARCHIVE } from '../archive.ts'

/**
 * Decode a Session archive for the read-only Desktop views.
 * @param bytes - Local ZIP or authenticated plaintext.
 * @param signal - Lifetime of the current selection.
 * @returns The root log, subagent logs and images.
 */
export function readArchive(bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal): ReturnType<typeof readSessionArchive> {
  return readSessionArchive(bytes, signal, {
    event: (event, index) => validateSeedEvent(event, index, 'detached'),
  })
}
