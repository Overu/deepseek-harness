/** Supply the authenticated model catalog before the built profile starts. */
import { readFileSync } from 'node:fs'

const fixture = JSON.parse(readFileSync(new URL('./model-catalog.json', import.meta.url), 'utf8'))
// A running Host reuses its catalog across selector reads. Set capabilities per scenario.
const catalog = { ...fixture, data: fixture.data.map(model => ({
  ...model,
  default_reasoning_effort: 'high',
  capabilities: model.id === 'deepseek-flash' && process.env.DSH_TEST_MODEL_CATALOG === 'qwen-default'
    ? { ...model.capabilities, tools: false } : model.capabilities,
})) }
const originalFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (url.startsWith('https://gapi-test.insight-aigc.com/insight-harness-service/api/desktop/plugins/')) {
    return Promise.resolve(Response.json({ code: 404 }))
  }
  if (url === 'https://gapi-test.insight-aigc.com/insight-harness-llm-gateway/v1/models') {
    return Promise.resolve(Response.json(catalog))
  }
  return originalFetch(input, init)
}
