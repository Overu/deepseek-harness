/** Account-local installation journal. Only files produced by verified downloads can be restoration sources. */
import { createHash } from 'node:crypto'
import { lstat, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import type { CenterCandidate } from './plugin-center-api.ts'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const artifact = z.object({
  pluginVersion: z.string().min(1).max(256),
  sha256: digest,
  fileSize: z.number().int().positive().max(10 * 1024 * 1024),
})
const journal = z.object({
  failures: z.record(digest, z.number().int().min(1).max(2)),
  good: artifact.optional(),
  pending: z.object({
    target: artifact,
    operationId: z.string(),
    restoring: z.boolean(),
  }).optional(),
  // A successful Host load alone cannot clear the counter of a failing client.
  clientFailure: z.string().optional(),
  probe: artifact.optional(),
  previous: artifact.optional(),
})

export type CenterArtifact = z.infer<typeof artifact>
export type CenterJournal = z.infer<typeof journal>

const privateFile = { mode: 0o600, dirMode: 0o700 }
const hash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/** The installed version and content identify a package even after it is re-published. */
export function packageKey(target: CenterArtifact): string {
  return hash(JSON.stringify([target.pluginVersion, target.sha256]))
}

export class CenterStore {
  private readonly directory: string
  private readonly filename: string

  constructor(home: string, kernel: string) {
    this.directory = join(home, 'plugin-data', 'insight-center-update', hash(kernel).slice(0, 16))
    this.filename = join(this.directory, 'state.json')
  }

  async read(): Promise<CenterJournal> {
    try {
      return journal.parse(JSON.parse(await readFile(this.filename, 'utf8')))
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { failures: {} }
      throw error
    }
  }

  async save(state: CenterJournal): Promise<void> {
    await writeFileAtomic(this.filename, JSON.stringify(journal.parse(state)), privateFile)
  }

  path(target: CenterArtifact): string {
    return join(this.directory, digest.parse(target.sha256) + '.tgz')
  }

  async stage(candidate: CenterCandidate, data: Uint8Array): Promise<CenterArtifact> {
    const target = artifact.parse(candidate)
    if (data.length !== target.fileSize || hash(data) !== target.sha256) throw new Error('Invalid center archive')
    await writeFileAtomic(this.path(target), data, privateFile)
    return target
  }

  async intact(target: CenterArtifact): Promise<boolean> {
    const path = this.path(target)
    try {
      const file = await lstat(path)
      return file.isFile() && file.size === target.fileSize && hash(await readFile(path)) === target.sha256
    } catch {
      // An unreadable archive cannot be used to recover an installation.
      return false
    }
  }

  /** Only discard a known inactive file after the profile and journal have both moved on. */
  async discard(target: CenterArtifact, state: CenterJournal, source: string | undefined): Promise<void> {
    if (source === this.path(target) || [state.good, state.pending?.target, state.previous, state.probe]
      .some(item => item?.sha256 === target.sha256)) return
    await unlink(this.path(target)).catch(() => {
      // A cache cleanup failure must not revert a committed installation.
    })
  }
}
