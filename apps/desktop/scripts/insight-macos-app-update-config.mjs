/** Write and verify the Insight updater feed sealed into a macOS application. */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dump, load } from 'js-yaml'

/**
 * Require electron-builder's selected feed to match the Insight release destination.
 * @param {unknown} publish - Electron-builder publish providers.
 * @param {{ publicUrl: string, channel: 'nightly' | 'latest' }} update - Expected Insight feed.
 * @returns {void}
 */
export function assertInsightMacOSPublishFeed(publish, update) {
  if (!Array.isArray(publish) || publish.length !== 1
    || typeof publish[0] !== 'object' || publish[0] === null
    || publish[0].provider !== 'generic' || publish[0].url !== update.publicUrl
    || publish[0].channel !== update.channel) {
    throw new Error('Insight macOS update config: publish provider does not match the release feed')
  }
}

/**
 * Write the selected Insight feed before the application is signed.
 * @param {string} resourcesDir - Application Resources directory.
 * @param {{ publicUrl: string, channel: 'nightly' | 'latest' }} update - Insight feed.
 * @param {string} updaterCacheDirName - Electron updater cache directory.
 * @returns {Promise<void>} Resolves when the configuration is written.
 */
export async function writeInsightMacOSUpdateConfig(resourcesDir, update, updaterCacheDirName) {
  if (!update.publicUrl || !updaterCacheDirName || !['latest', 'nightly'].includes(update.channel)) {
    throw new Error('Insight macOS update config: invalid feed or cache directory')
  }
  await writeFile(join(resourcesDir, 'app-update.yml'), dump({
    provider: 'generic', url: update.publicUrl, channel: update.channel, updaterCacheDirName,
  }, { lineWidth: -1, noRefs: true }))
}

/**
 * Check the signed application retains its selected Insight feed.
 * @param {string} appPath - Application bundle directory.
 * @param {{ publicUrl: string, channel: 'nightly' | 'latest' }} update - Expected Insight feed.
 * @param {string} [updaterCacheDirName] - Exact updater cache directory when known.
 * @returns {Promise<void>} Resolves if all fields match.
 */
export async function verifyInsightMacOSUpdateConfig(appPath, update, updaterCacheDirName) {
  const path = join(appPath, 'Contents', 'Resources', 'app-update.yml')
  const data = load(await readFile(path, 'utf8'))
  if (typeof data !== 'object' || data === null || Array.isArray(data)
    || data.provider !== 'generic' || data.url !== update.publicUrl || data.channel !== update.channel
    || typeof data.updaterCacheDirName !== 'string' || data.updaterCacheDirName.length === 0
    || (updaterCacheDirName !== undefined && data.updaterCacheDirName !== updaterCacheDirName)) {
    throw new Error(`Insight macOS update config: ${path} does not match ${update.publicUrl}`)
  }
}
