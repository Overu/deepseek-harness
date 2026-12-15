/** Account-local Desktop profile preparation under the project manager's exclusive lock. */
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import { prepareCuaProfile } from './cua-configuration.ts'
import { InsightImageConfiguration } from './image-configuration.ts'

const retiredBundle = '@deepseek-ai/dsh-cua-bundle'
const backupName = '.insight-cua-profile-backup.json'
const backupSchema = z.object({
  version: z.literal(1), manifest: z.string(), patch: z.string().nullable(),
})

async function optionalText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function legacyState(text: string): 'selected' | 'installed' | undefined {
  const manifest = JSON.parse(text) as { dependencies?: Record<string, unknown>; dsh?: { profile?: { bundles?: unknown } } }
  const bundles = manifest.dsh?.profile?.bundles
  if (Array.isArray(bundles) && bundles.includes(retiredBundle)) return 'selected'
  return Object.hasOwn(manifest.dependencies ?? {}, retiredBundle) ? 'installed' : undefined
}

async function hasBackup(path: string): Promise<boolean> {
  const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (existing === undefined) return false
  if (existing.isFile()) {
    const saved = backupSchema.safeParse(JSON.parse(await readFile(path, 'utf8')))
    if (saved.success && legacyState(saved.data.manifest) !== undefined) return true
  }
  throw new HarnessError(`Invalid ${backupName} in the Desktop profile. Preserve it before retrying.`, 'INSIGHT_PROFILE_BACKUP_INVALID')
}

async function patchPath(directory: string): Promise<string | undefined> {
  try {
    return await realpath(join(directory, 'cordis.patch.yml'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function prepareLegacyProfile(dir: string): Promise<void> {
  const manifest = await optionalText(join(dir, 'package.json'))
  if (manifest === null) return
  const state = legacyState(manifest)
  if (state === undefined) return
  const backup = join(dir, backupName)
  const saved = await hasBackup(backup)
  const profilePath = await patchPath(dir)
  const patch = profilePath === undefined ? null : await readFile(profilePath, 'utf8')
  if (!saved) {
    await writeFileAtomic(backup, JSON.stringify({ version: 1, manifest, patch }) + '\n', { mode: 0o600 })
  }
  if (state !== 'selected' || profilePath === undefined || patch === null) return
  const local = prepareCuaProfile(patch)
  if (local !== patch) await writeFileAtomic(profilePath, local, { mode: 0o600 })
}

/** Preserves the pre-migration profile and applies the account's image defaults after initialization. */
export class InsightProfilePreparation {
  private readonly images: InsightImageConfiguration

  /** @param home - Active account's Harness home. */
  constructor(home: string) {
    this.images = new InsightImageConfiguration(home)
  }

  /**
   * Back up the original configuration before preparing profile overrides for Computer Use.
   * @param profileDir - Locked Desktop profile of the authenticated account.
   */
  async beforeInitialize(profileDir: string): Promise<void> {
    try {
      await prepareLegacyProfile(profileDir)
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
