/** Supply the authenticated model catalog before the built profile starts. */
import { readFileSync } from 'node:fs'

const fixture = JSON.parse(readFileSync(new URL('./model-catalog.json', import.meta.url), 'utf8'))
const catalog = { ...fixture, data: fixture.data.map(model => ({ ...model, default_reasoning_effort: 'high' })) }
let requests = 0
const originalFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (url === 'https://gapi-test.insight-aigc.com/insight-harness-llm-gateway/v1/models') {
    requests += 1
    const data = requests === 1
      ? [{ ...catalog.data[0], capabilities: { ...catalog.data[0].capabilities, tools: false } }, ...catalog.data.slice(1)]
      : catalog.data
    return Promise.resolve(Response.json({ ...catalog, data }))
  }
  return originalFetch(input, init)
}
