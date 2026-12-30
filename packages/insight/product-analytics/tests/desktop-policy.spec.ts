/** The sender runs in the parent and the policy writer in its Node child, as in Desktop. */
import { promisify } from 'node:util'
import { execFile, execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createInsightDesktopTelemetry } from '../src/desktop-telemetry.ts'

const account = { environment: 'test', userId: 'fixture' }
const other = { environment: 'test', userId: 'another' }
const record = (eventName: string) => ({ eventName, channel: 'product' as const, timestamp: Date.now() })
const metric = { name: 'main_process_rss_bytes' as const, value: 100, timestamp: Date.now() }

const driver = ['--import', 'tsx/esm', join(import.meta.dirname, 'fixtures/preference-host.ts')]

function publish(home: string, ...changes: string[]) {
  execFileSync(process.execPath, [...driver, home, ...changes],
    { timeout: 10_000 })
}

it('uses the current Host choice even before file notifications and drops queues across rapid changes and accounts', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'insight-main-policy-'))
  // Desktop account-scope keys for the two test users.
  const home = join(userData, 'insight', 'accounts', 'c63510366d17b17ec0fd73c2eb935ffd', 'harness')
  const second = join(userData, 'insight', 'accounts', 'd2f10128500b001426445607db1757aa', 'harness')
  const bodies: string[] = []
  const send = vi.fn(async (_url, init: RequestInit) => {
    if (typeof init.body !== 'string') throw new Error('Expected a JSON request body')
    bodies.push(init.body)
    return new Response('{}')
  })
  vi.stubGlobal('fetch', send)
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_OTLP_URL', 'https://collector.example/v1/logs')
  vi.stubEnv('DSH_INSIGHT_ANALYTICS_AUTHORIZATION', 'Basic fixture')
  const start = () => createInsightDesktopTelemetry({ userData, serviceVersion: '1' })
  let sender: Awaited<ReturnType<typeof start>>
  try {
    await mkdir(home, { recursive: true })
    await mkdir(second, { recursive: true })
    // A previous Main process crashed, and the current instance reused its PID.
    await writeFile(join(home, `.insight-analytics-preference.json.${process.pid}.active`), '1')
    sender = await start()
    if (!sender) throw new Error('Missing sender')
    sender.record(record('pre-login'), { environment: 'test' })
    sender.record(record('unconfirmed'), account)
    expect(await sender.readRecords({})).toEqual([])
    publish(home, 'restore')
    sender.record(record('active'), account)
    sender.metric(metric, account)
    await sender.flush()
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toContain('active')
    expect(bodies[1]).toContain(metric.name)
    sender.record(record('queued'), account)
    publish(home, 'off')
    sender.record(record('blocked'), account)
    sender.metric(metric, account)
    expect((await sender.readRecords({})).map(item => item.eventName)).toEqual(['active', 'queued'])
    await sender.flush()
    await sender.shutdown()
    expect(bodies).toHaveLength(2)
    publish(home, 'restore')
    sender = await start()
    if (!sender) throw new Error('Missing restarted sender')
    sender.record(record('still-off'), account)
    expect(await sender.readRecords({})).toEqual([])
    publish(home, 'on')
    sender.record(record('before-fast-toggle'), account)
    publish(home, 'off', 'on')
    await sender.flush()
    expect(bodies).toHaveLength(2)
    sender.record(record('after-toggle'), account)
    await sender.flush()
    expect(bodies.at(-1)).toContain('after-toggle')
    sender.record(record('old-account'), account)
    publish(second, 'restore')
    sender.record(record('new-account'), other)
    await sender.flush()
    expect(bodies).toHaveLength(4)
    expect(bodies.at(-1)).toContain('new-account')
    expect(bodies.join('')).not.toMatch(/old-account|unconfirmed|still-off|blocked|queued|pre-login|before-fast-toggle/u)
    let inFlight: AbortSignal | undefined
    send.mockImplementationOnce(async (_url, init) => {
      const signal = init.signal!
      inFlight = signal
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      return new Response('{}')
    })
    sender.record(record('in-flight'), other)
    const draining = sender.flush()
    expect(inFlight?.aborted).toBe(false)
    await promisify(execFile)(process.execPath, [...driver, second, 'confirm'], { timeout: 10_000 })
    expect(inFlight?.aborted).toBe(true)
    await draining
    expect(sender.enabled()).toBe(false)
    publish(second, 'on')
    sender.record(record('pending'), other)
    await writeFile(join(second, 'insight-analytics-preference.json'), '{}')
    sender.metric(metric, other)
    await sender.shutdown()
    expect(bodies).toHaveLength(4)
  } finally {
    await sender?.shutdown()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await rm(userData, { recursive: true, force: true })
  }
}, 20_000)
