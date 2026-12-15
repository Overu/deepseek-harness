/** A shared preview preference must not publish the active profile's Computer Use selection. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import z from '@deepseek-ai/schemastery'
import { configurationFixture } from './configuration-fixture.ts'

it.each(['{enabled: true, blockAnimations: true}', '!!js "({enabled: true, blockAnimations: true})"'])(
  'keeps a profile switch independent of shared preview edits with %s', async (config) => {
    const { ctx, profile, home, start } = await configurationFixture({ hmr: false, schema: z.object({
      enabled: z.boolean().default(false).volatile(), blockPreview: z.boolean().default(false).volatile(),
    }) })
    await ctx.fiber.dispose()
    const file = join(home, 'cordis.patch.yml')
    const original = '- id: ui-cua\n  config: {blockPreview: true}\n'
    writeFileSync(file, original)
    const rows = '- insert: [{id: ui-cua, name: "cordis:probe"}]\n'
    writeFileSync(profile.patchPath, rows + `- id: ui-cua\n  config: ${config}\n`)
    const desktop = await start()
    const value = (app: typeof ctx) => app.settings.describe().find(row => row.ns === 'ui-cua')?.value
    expect(value(desktop)).toEqual({ enabled: true, blockPreview: true })
    for (const enabled of [false, true]) {
      await desktop.settings.mutate('ui-cua', [{ op: 'set', path: ['enabled'], value: enabled }])
      expect(value(desktop)).toEqual({ enabled, blockPreview: true })
      expect(readFileSync(file, 'utf8')).toBe(original)
      expect(readFileSync(profile.patchPath, 'utf8')).toContain('blockAnimations: true')
    }
    await desktop.settings.mutate('ui-cua', [{ op: 'set', path: ['blockPreview'], value: false }])
    expect(readFileSync(file, 'utf8')).not.toContain('enabled')
    await desktop.fiber.dispose()
    const restarted = await start()
    expect(value(restarted)).toEqual({ enabled: true, blockPreview: false })
    await restarted.fiber.dispose()
    writeFileSync(profile.patchPath, rows)
    expect(value(await start())).toEqual({ enabled: false, blockPreview: false })
  })

it('keeps a whole Home expression intact when a settings form cannot edit its fields', async () => {
  const { ctx, profile, home, start } = await configurationFixture({ hmr: false, schema: z.object({
    enabled: z.boolean().default(false).volatile(), blockPreview: z.boolean().default(false).volatile(),
  }) })
  await ctx.fiber.dispose()
  const file = join(home, 'cordis.patch.yml')
  const original = '- id: ui-cua\n  config: !!js "({blockPreview: true})"\n'
  const local = '- insert: [{id: ui-cua, name: "cordis:probe"}]\n- id: ui-cua\n  config: {enabled: true}\n'
  writeFileSync(file, original)
  writeFileSync(profile.patchPath, local)
  const app = await start()
  expect(app.settings.describe().find(row => row.ns === 'ui-cua')?.value).toEqual({ enabled: true, blockPreview: true })
  await expect(app.settings.mutate('ui-cua', [{ op: 'set', path: ['enabled'], value: false }])).rejects.toThrow('not volatile')
  expect(readFileSync(file, 'utf8')).toBe(original)
  expect(readFileSync(profile.patchPath, 'utf8')).toBe(local)
})
