/** Verify the Memory routes used at Desktop startup through the authenticated Web profile. */
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { launchWebScaffold } from '../../../../apps/web/tests/scaffold.ts'

it('serves Memory settings, notifications and collaboration only to an authenticated owner', async () => {
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: fileURLToPath(new URL('..', import.meta.url)), enabled: true }] },
  })
  try {
    const enabled = await scaffold.hostFetch('/memory-evolve/api/config', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ patch: { notifyEnabled: true, coiEnabled: true } }),
    })
    expect(enabled.status).toBe(200)
    for (const path of ['/memory-evolve/api/config', '/memory-evolve/api/notifications/unread', '/memory-evolve/api/coi/config']) {
      expect((await fetch(new URL(path, scaffold.baseUrl))).status, path).toBe(401)
      const response = await scaffold.hostFetch(path)
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type'), path).toContain('application/json')
    }
  } finally {
    await scaffold.close()
  }
})
