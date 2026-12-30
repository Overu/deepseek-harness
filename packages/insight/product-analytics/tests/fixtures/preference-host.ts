/** Child process publishing the same account decision as the Desktop Host. */
import { readPreference, waitForMain, writePreference } from '../../src/preference.ts'

const [home, ...changes] = process.argv.slice(2)
if (!home) throw new Error('Missing account directory')
for (const change of changes) {
  const enabled = change === 'restore' ? readPreference(home) : change === 'on'
  writePreference(home, enabled, true)
  if (change === 'confirm') {
    const controller = new AbortController()
    const deadline = setTimeout(() => { controller.abort() }, 5000)
    try {
      if (!await waitForMain(home, controller.signal)) throw new Error('Main did not release the old permission')
    } finally { clearTimeout(deadline) }
  }
}
