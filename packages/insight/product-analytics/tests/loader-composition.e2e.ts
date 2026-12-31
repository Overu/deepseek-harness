/** Loader composition, RPC and authenticated OTLP delivery use real transports. */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { runLoaderSmoke, LOADER_SMOKE_TEST_TIMEOUT_MS } from '@deepseek-ai/dsh-loader-smoke'

it('exports account-bound Logs and Metrics through RPC and preserves identity on HTTP retry', async () => {
  let captures: { path: string; body: object }[] = []
  const driver = resolve(import.meta.dirname, 'fixtures/driver.ts')
  await runLoaderSmoke({
    label: 'Insight analytics composition', tempDirPrefix: 'insight-analytics-',
    mode: 'lib',
    binScript: driver, libBinScript: driver,
    configPath: resolve(import.meta.dirname, 'fixtures/telemetry.patch.yml'),
    tsconfigPath: resolve(import.meta.dirname, '../../../../tsconfig.base.json'),
    inspect: async (cwd) => { captures = JSON.parse(await readFile(resolve(cwd, 'captures.json'), 'utf8')) as typeof captures },
  })
  const resourceAttributes: unknown = expect.arrayContaining([
    { key: 'service.name', value: { stringValue: 'dsh' } },
    { key: 'service.version', value: { stringValue: 'synthetic-release' } },
    { key: 'deployment.environment.name', value: { stringValue: 'test' } },
    { key: 'os.type', value: { stringValue: process.platform === 'win32' ? 'windows' : process.platform } },
    { key: 'app.platform', value: { stringValue: 'desktop' } },
  ])
  const logAttributes: unknown = expect.arrayContaining([
    { key: 'log.record.uid', value: { stringValue: 'integration-event' } },
    { key: 'schema_version', value: { doubleValue: 1 } },
    { key: 'page_name', value: { stringValue: 'skill_center' } },
    { key: 'surface', value: { stringValue: 'main_panel' } },
    { key: 'entry', value: { stringValue: 'unknown' } },
    { key: 'user_id', value: { stringValue: 'integration-user' } },
  ])
  const expected = {
    path: '/v1/logs', authorization: 'Basic dGVzdDpzZWNyZXQ=', contentType: 'application/json',
    body: { resourceLogs: [{ resource: { attributes: resourceAttributes }, scopeLogs: [{ logRecords: [{ eventName: 'page_view', timeUnixNano: '1800000000000000000',
      attributes: logAttributes,
    }] }] }] },
  }
  expect(captures.filter(capture => capture.path === '/v1/logs')).toMatchObject([expected, expected])
  const metricAttributes: unknown = expect.arrayContaining([
    { key: 'user_id', value: { stringValue: 'integration-user' } },
    { key: 'mode', value: { stringValue: 'resume' } },
  ])
  expect(captures.find(capture => capture.path === '/v1/metrics'
    && JSON.stringify(capture.body).includes('"name":"session_load_ms"'))).toMatchObject({
    authorization: 'Basic dGVzdDpzZWNyZXQ=', contentType: 'application/json',
    body: { resourceMetrics: [{ resource: { attributes: resourceAttributes }, scopeMetrics: [{
      scope: { name: '@insight-ai/product-analytics' }, metrics: [{
        name: 'session_load_ms', unit: 'ms', histogram: { dataPoints: [{ sum: 42, attributes: metricAttributes }] },
      }],
    }] }] },
  })
  const payloads = JSON.stringify(captures.map(capture => capture.body))
  expect(payloads).not.toContain('blocked-log')
  expect(payloads).not.toContain('"sum":999')
  for (const key of ['environment', 'app_version', 'platform', 'client_type']) {
    expect(payloads).not.toContain(`"key":"${key}"`)
  }
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
