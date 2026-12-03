/** Keyless navigation through Insight's real bundle and the Web Loader. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, vi } from 'vitest'
import { launchWebScaffold, seedSession, watchConsole } from '../../../../apps/web/tests/scaffold.ts'
import { newEnglishPage } from '../../../../apps/web/tests/support.ts'

it('keeps sidebar plugin creation and removes plugin actions from the right-sidebar Start page', async () => {
  vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', 'test')
  vi.stubEnv('DSH_INSIGHT_SKILL_PROXY_NODE', process.execPath)
  try {
    const scaffold = await launchWebScaffold({
      profile: { hmr: false, packages: [
        { dir: fileURLToPath(new URL('../../desktop-integration', import.meta.url)), enabled: true },
      ] },
      extraOverlayPath: [
        fileURLToPath(new URL('../../../../apps/web/tests/pin-browse-picker.overlay.yml', import.meta.url)),
        fileURLToPath(new URL('./fixtures/insight-navigation.overlay.yml', import.meta.url)),
      ],
    })
    try {
      const fixture = await readFile(new URL('../../../../snapshots/web/steering/session.v4.jsonl', import.meta.url), 'utf8')
      await seedSession(scaffold, fixture, 'insight-entry-navigation')
      const browser = await chromium.launch()
      try {
        const page = await newEnglishPage(browser)
        const tripwire = watchConsole(page)
        await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
        const nav = page.getByRole('navigation', { name: 'Global panels' })
        await nav.getByRole('button', { name: 'More', exact: true }).click()
        const menu = page.getByRole('menu')
        await menu.getByRole('menuitem', { name: 'Create your plugin', exact: true }).waitFor()
        expect(await menu.getByRole('menuitem').allTextContents()).toEqual(['Create your plugin'])
        await page.keyboard.press('Escape')
        await nav.getByRole('button', { name: 'Plugins', exact: true }).click()
        expect(await nav.getByRole('button', { name: 'Plugins', exact: true }).getAttribute('aria-current')).toBe('page')

        await page.locator('[role="treeitem"]').first().click()
        await page.locator('[data-row-key="session:insight-entry-navigation"]').click()
        await page.getByRole('button', { name: 'Open right sidebar', exact: true }).click()
        const column = page.locator('[data-rightbar-col]')
        await column.locator('[data-sidebar-right-guide]').waitFor()
        expect(await column.getByRole('button', { name: 'More tools', exact: true }).count()).toBe(0)
        expect(tripwire.pageErrors).toEqual([])
      } finally {
        await browser.close()
      }
    } finally {
      await scaffold.close()
    }
  } finally {
    vi.unstubAllEnvs()
  }
})
