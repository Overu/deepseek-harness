import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertInsightMacOSPublishFeed, verifyInsightMacOSUpdateConfig, writeInsightMacOSUpdateConfig } from '../scripts/insight-macos-app-update-config.mjs'

describe('Insight macOS update config', () => {
  it.each(['latest', 'nightly'] as const)('retains the signed %s feed and rejects a changed URL, channel, or cache directory', async (channel) => {
    const app = await mkdtemp(join(tmpdir(), 'insight-macos-update-'))
    const resources = join(app, 'Contents', 'Resources')
    const update = { channel, publicUrl: 'https://updates.example.com/releases/v1/targets/darwin-arm64/' }
    try {
      await mkdir(resources, { recursive: true })
      const feed = { provider: 'generic', url: update.publicUrl, channel }
      expect(() => { assertInsightMacOSPublishFeed([feed], update) }).not.toThrow()
      expect(() => { assertInsightMacOSPublishFeed([{ ...feed, url: 'https://other.example.com/' }], update) }).toThrow()
      expect(() => { assertInsightMacOSPublishFeed([{ ...feed, channel: 'develop' }], update) }).toThrow()
      await writeInsightMacOSUpdateConfig(resources, update, 'insight-updater')
      await expect(verifyInsightMacOSUpdateConfig(app, update, 'insight-updater')).resolves.toBeUndefined()
      await expect(verifyInsightMacOSUpdateConfig(app, { ...update, publicUrl: 'https://other.example.com/' })).rejects.toThrow()
      await expect(verifyInsightMacOSUpdateConfig(app, { ...update, channel: channel === 'latest' ? 'nightly' : 'latest' })).rejects.toThrow()
      await expect(verifyInsightMacOSUpdateConfig(app, update, 'other-updater')).rejects.toThrow()
      const file = join(resources, 'app-update.yml')
      const original = await readFile(file, 'utf8')
      await writeFile(file, original.replace('provider: generic', 'provider: github'))
      await expect(verifyInsightMacOSUpdateConfig(app, update)).rejects.toThrow()
    } finally {
      await rm(app, { recursive: true, force: true })
    }
  })
})
