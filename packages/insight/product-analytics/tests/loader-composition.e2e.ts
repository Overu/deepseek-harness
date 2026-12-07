/** Loader composition, RPC and authenticated OTLP delivery use real transports. */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { runLoaderSmoke, LOADER_SMOKE_TEST_TIMEOUT_MS } from '@deepseek-ai/dsh-loader-smoke'

it('exports a model switch through RPC and preserves its identity on HTTP retry', async () => {
  let captures: unknown
  const driver = resolve(import.meta.dirname, 'fixtures/driver.ts')
  await runLoaderSmoke({
    label: 'Insight analytics composition', tempDirPrefix: 'insight-analytics-',
    mode: 'lib',
    binScript: driver, libBinScript: driver,
    configPath: resolve(import.meta.dirname, 'fixtures/telemetry.patch.yml'),
    tsconfigPath: resolve(import.meta.dirname, '../../../../tsconfig.base.json'),
    inspect: async (cwd) => { captures = JSON.parse(await readFile(resolve(cwd, 'captures.json'), 'utf8')) },
  })
  const resourceAttributes: unknown = expect.arrayContaining([
    { key: 'service.name', value: { stringValue: 'dsh' } },
    { key: 'service.version', value: { stringValue: 'synthetic-release' } },
  ])
  const logAttributes: unknown = expect.arrayContaining([
    { key: 'log.record.uid', value: { stringValue: 'integration-event' } },
    { key: 'schema_version', value: { intValue: 1 } },
    { key: 'switch_from', value: { stringValue: 'test/first' } },
    { key: 'switch_to', value: { stringValue: 'test/second' } },
    { key: 'user_id', value: { stringValue: 'integration-user' } },
  ])
  const expected = {
    authorization: 'Basic dGVzdDpzZWNyZXQ=', contentType: 'application/json',
    body: { resourceLogs: [{ resource: { attributes: resourceAttributes }, scopeLogs: [{ logRecords: [{ eventName: 'model_switch', timeUnixNano: '1800000000000000000',
      attributes: logAttributes,
    }] }] }] },
  }
  expect(captures).toMatchObject([expected, expected])
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
