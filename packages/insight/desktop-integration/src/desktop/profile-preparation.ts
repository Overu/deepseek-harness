/** Account-local Desktop profile preparation under the project manager's exclusive lock. */
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import { InsightImageConfiguration } from './image-configuration.ts'

const retiredBundle = '@deepseek-ai/dsh-cua-bundle'
const backupName = '.insight-cua-profile-backup.json'
const backupSchema = z.object({ version: z.literal(1), manifest: z.string(), patch: z.string().nullable() })

async function optionalText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function referencesRetiredBundle(text: string): boolean {
  const manifest = JSON.parse(text) as { dependencies?: Record<string, unknown>; dsh?: { profile?: { bundles?: unknown } } }
  const bundles = manifest.dsh?.profile?.bundles
  return Object.hasOwn(manifest.dependencies ?? {}, retiredBundle) || (Array.isArray(bundles) && bundles.includes(retiredBundle))
}

async function saveLegacyProfile(dir: string): Promise<void> {
  const manifest = await optionalText(join(dir, 'package.json'))
  if (manifest === null || !referencesRetiredBundle(manifest)) return
  const backup = join(dir, backupName)
  const existing = await lstat(backup).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (existing !== undefined) {
    if (existing.isFile()) {
      const saved = backupSchema.safeParse(JSON.parse(await readFile(backup, 'utf8')))
      if (saved.success && referencesRetiredBundle(saved.data.manifest)) return
    }
    throw new HarnessError(`Invalid ${backupName} in the Desktop profile. Preserve it before retrying.`, 'INSIGHT_PROFILE_BACKUP_INVALID')
  }
  const patch = await optionalText(join(dir, 'cordis.patch.yml'))
  await writeFileAtomic(backup, JSON.stringify({ version: 1, manifest, patch }) + '\n', { mode: 0o600 })
}

/** Preserves the pre-migration profile and applies the account's image defaults after initialization. */
export class InsightProfilePreparation {
  private readonly images: InsightImageConfiguration

  /** @param home - Active account's Harness home. */
  constructor(home: string) {
    this.images = new InsightImageConfiguration(home)
  }

  /**
   * Save the first legacy Computer Use configuration before Desktop creates or updates either file.
   * @param profileDir - Locked Desktop profile of the authenticated account.
   */
  async beforeInitialize(profileDir: string): Promise<void> {
    try {
      await saveLegacyProfile(profileDir)
    } catch (cause) {
      if (cause instanceof HarnessError) throw cause
      throw new HarnessError(`Cannot preserve the Desktop profile. Check package.json, cordis.patch.yml and ${backupName}.`,
        'INSIGHT_PROFILE_BACKUP_FAILED', { cause })
    }
  }

  /**
   * Apply saved image overrides after Desktop has created the profile.
   * @param profileDir - Initialized profile, still under the same lock.
   * @returns Completion of all profile and account patch writes.
   */
  prepare(profileDir: string): Promise<void> {
    return this.images.prepare(profileDir)
  }
}
