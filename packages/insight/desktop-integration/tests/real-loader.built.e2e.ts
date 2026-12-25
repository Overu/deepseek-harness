/** Built-profile evidence for the complete Insight desktop composition. */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'
import { afterEach, expect, it } from 'vitest'
import { INSIGHT_REQUIRED_BUNDLES } from '../src/desktop/product-environment.ts'

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))
const cliSource = join(repoRoot, 'apps/cli/src/bin.ts')
const catalogPreload = pathToFileURL(fileURLToPath(new URL('./fixtures/model-catalog-preload.mjs', import.meta.url))).href
const observer = pathToFileURL(fileURLToPath(new URL('./fixtures/real-loader-observer.mjs', import.meta.url))).href
const requiredBundles = [
  ['@insight-ai/desktop-integration', 'packages/insight/desktop-integration'],
  ['@insight-ai/desktop-canvas-plugin', 'packages/insight/canvas'],
  ['@insight-ai/desktop-media-upload-plugin', 'packages/insight/media-upload'],
  ['@insight-ai/session-share', 'packages/insight/session-share'],
  ['dsh-memory-evolve', 'packages/insight/memory-evolve'],
  ['dsh-prompt-enhance', 'packages/insight/prompt-enhance'],
  ['@insight-ai/skill-center', 'packages/insight/skill-center'],
  ['@insight-ai/product-analytics', 'packages/insight/product-analytics'],
  ['@insight-ai/builtin-skill-extensions', 'packages/insight/builtin-skill-extensions'],
] as const
const requiredBundleNames = requiredBundles.map(([name]) => name)
const desktopHostBundle = ['@deepseek-ai/dsh-desktop-host', 'apps/desktop-host'] as const
const requiredBundlesEnvironment = JSON.stringify(requiredBundleNames)
const profileRegistry = 'https://registry.insight.example/'
const builtArtifactsAvailable = requiredBundles.every(([, directory]) =>
  existsSync(join(repoRoot, directory, 'lib/index.js'))
  && (directory === 'packages/insight/media-upload' || directory === 'packages/insight/builtin-skill-extensions'
    || existsSync(join(repoRoot, directory, 'lib/client.js'))),
)
const stopGraceMs = 5_000
const stopKillMs = 5_000
const outputLimit = 32 * 1024
const roots: string[] = []
const children: ChildProcess[] = []

interface CompositionObservation {
  readonly bundles: Array<{
    readonly name: string
    readonly readOnlyReason: string | undefined
    readonly enabled: boolean
    readonly topLevelPluginEntryId: string | undefined
    readonly topLevelPluginReadOnlyReason: string | undefined
  }>
  readonly rejectedBundleChanges: Array<{
    readonly name: string
    readonly disable: { readonly application: string; readonly changed: boolean; readonly errorCode: string | undefined }
    readonly remove: { readonly application: string; readonly changed: boolean; readonly errorCode: string | undefined }
    readonly disablePlugin: { readonly application: string; readonly changed: boolean; readonly errorCode: string | undefined }
  }>
  readonly web: { readonly configuredProvider: string | undefined; readonly registeredProvider: boolean }
  readonly uploadToolRegistered: boolean
  readonly officeToolsRegistered: boolean
  readonly registry: string | null
  readonly clientEntries: Array<{ readonly id: string; readonly status: number; readonly contentType: string | null }>
  readonly builtinSkillExtensions: string | undefined
  readonly attachmentNormalization: { readonly maxPixels: number; readonly maxDimension: number; readonly maxBytes: number }
  readonly remoteConfigMounted: boolean
  readonly centerUpdateMounted: boolean
  readonly visibleSessions: number
  readonly installedSkills: number
  readonly customSkills: number
  readonly defaultModel: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
}

afterEach(async () => {
  const stopped = await Promise.allSettled(children.splice(0).map(stop))
  const removed = await Promise.allSettled(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  const failures: Error[] = []
  for (const result of [...stopped, ...removed]) {
    if (result.status === 'rejected') failures.push(result.reason instanceof Error ? result.reason : new Error(String(result.reason)))
  }
  if (failures.length > 0) throw new AggregateError(failures, 'Insight Loader fixture cleanup failed.')
})

/** Start a built real `dsh` Web profile with every required Insight bundle and an IPC observer profile patch. */
async function launch(catalog: 'standard' | 'qwen-default') {
  const root = await mkdtemp(join(tmpdir(), 'dsh-insight-real-loader-'))
  roots.push(root)
  const profile = join(root, 'home', 'profiles', 'insight-loader')
  await Promise.all([desktopHostBundle, ...requiredBundles].map(async ([name, directory]) => {
    const destination = join(profile, 'node_modules', ...name.split('/'))
    await mkdir(join(destination, '..'), { recursive: true })
    await symlink(join(repoRoot, directory), destination, process.platform === 'win32' ? 'junction' : 'dir')
  }))
  await writeFile(join(profile, 'package.json'), JSON.stringify({
    name: 'insight-loader-profile', private: true,
    dependencies: Object.fromEntries([desktopHostBundle, ...requiredBundles].map(([name, directory]) => [name, `file:${join(repoRoot, directory)}`])),
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', desktopHostBundle[0], ...requiredBundleNames] } },
  }) + '\n')
  await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([{
    id: 'plugin-manager', config: { registry: profileRegistry },
  }, {
    insert: [{ id: 'insight-loader-observer', name: observer }],
  }]) + '\n')

  return { ...startProfile(root, catalog), profile, root }
}

/** Start a fresh Host process against a new or previously used fixture home. */
function startProfile(root: string, catalog: 'standard' | 'qwen-default' = 'standard') {
  const launch = resolveExampleLaunch({
    srcBin: cliSource,
    mode: 'lib',
    configArgs: [
      '--profile', 'insight-loader', '--no-open', '--host', '127.0.0.1', '--port', '0',
    ],
    env: childEnvironment({
      NODE_OPTIONS: `--import=${catalogPreload}`,
      DSH_TEST_MODEL_CATALOG: catalog,
      DSH_HOME: join(root, 'home'),
      DSH_AGENTS_HOME: join(root, 'agents'),
      DSH_TELEMETRY_DISABLED: '1',
      DSH_INSIGHT_SERVICE_ENVIRONMENT: 'test',
      DSH_PRODUCT_REQUIRED_BUNDLES: requiredBundlesEnvironment,
      DSH_INSIGHT_SKILL_PROXY_NODE: process.execPath,
    }),
  })
  const child = spawn(launch.command, launch.args, {
    cwd: root,
    env: launch.env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  children.push(child)
  const notifications: unknown[] = []
  const active = Promise.withResolvers<undefined>()
  const composition = Promise.withResolvers<CompositionObservation>()
  const modelSelection = Promise.withResolvers<unknown>()
  const request = Promise.withResolvers<string>()
  const toolArgumentRetry = Promise.withResolvers<unknown>()
  const recordedCanvasFailure = Promise.withResolvers<unknown>()
  void Promise.allSettled([active.promise, composition.promise, modelSelection.promise, request.promise,
    toolArgumentRetry.promise, recordedCanvasFailure.promise])
  let output = ''
  const capture = (stream: 'stdout' | 'stderr') => (chunk: string): void => {
    const line = `${stream}: ${chunk}`
    output = `${output}${line}`.slice(-outputLimit)
  }
  child.stdout?.setEncoding('utf8').on('data', capture('stdout'))
  child.stderr?.setEncoding('utf8').on('data', capture('stderr'))
  child.once('error', (error) => { rejectSignals(error, active, composition, modelSelection, request, toolArgumentRetry, recordedCanvasFailure) })
  child.once('close', (code, signal) => {
    rejectSignals(new Error(`Insight Loader child exited before completion (code ${String(code)}, signal ${String(signal)}): ${output}`), active, composition, modelSelection, request, toolArgumentRetry, recordedCanvasFailure)
  })
  child.on('message', (message: unknown) => {
    if (!record(message) || typeof message.kind !== 'string') return
    if (message.kind === 'insight-notification') notifications.push(message)
    if (message.kind === 'insight-loader-active') active.resolve(undefined)
    if (message.kind === 'insight-loader-composition' && compositionRecord(message.observation)) composition.resolve(message.observation)
    if (message.kind === 'insight-loader-tool-argument-retry') toolArgumentRetry.resolve(message.observation)
    if (message.kind === 'insight-loader-recorded-canvas-failure') recordedCanvasFailure.resolve(message.observation)
    if (message.kind === 'insight-loader-error') {
      const error = new Error(typeof message.message === 'string' ? message.message : 'Insight Loader observer rejected the observation')
      composition.reject(error)
      modelSelection.reject(error)
      toolArgumentRetry.reject(error)
      recordedCanvasFailure.reject(error)
    }
    if (message.kind === 'insight-account-request' && typeof message.requestId === 'string' && message.operation === 'profile') {
      const profile = { userId: '1001', environment: 'test', productVersion: '1.0.0', platform: process.platform }
      child.send({ kind: 'insight-account-response', requestId: message.requestId, result: { ok: true, profile } })
    }
    if (message.kind === 'insight-account-request' && typeof message.requestId === 'string' && message.operation === 'access-token') {
      request.resolve(message.requestId)
      child.send({ kind: 'insight-account-response', requestId: message.requestId, result: { ok: true, accessToken: 'loader-fixture-token' } })
    }
    if (message.kind === 'insight-loader-model-selection') modelSelection.resolve(message.observation)
  })
  return {
    child, notifications, active: active.promise, composition: composition.promise, modelSelection: modelSelection.promise,
    request: request.promise, toolArgumentRetry: toolArgumentRetry.promise, recordedCanvasFailure: recordedCanvasFailure.promise,
  }
}

/** Remove inherited secrets and Node loader settings before starting the fixture child. */
function childEnvironment(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => {
    const [key, value] = entry
    return value !== undefined && !/(?:KEY|SECRET|TOKEN|PASSWORD)/iu.test(key) && key !== 'NODE_OPTIONS' && key !== 'NODE_PATH'
  })
  return { ...Object.fromEntries(inherited), ...extra }
}

/** Reject every pending signal when the profile process cannot complete the observation. */
function rejectSignals(
  error: Error,
  ...signals: Array<Pick<PromiseWithResolvers<unknown>, 'reject'>>
): void {
  for (const signal of signals) signal.reject(error)
}

/** Stop the profile through its IPC shutdown path, then escalate to signals if it misses bounded deadlines. */
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const closed = Promise.withResolvers<undefined>()
  child.once('close', () => { closed.resolve(undefined) })
  if (child.connected) child.send('stop')
  else child.kill('SIGTERM')
  if (await settlesWithin(closed.promise, stopGraceMs)) return
  child.kill('SIGTERM')
  if (await settlesWithin(closed.promise, stopKillMs)) return
  child.kill('SIGKILL')
  if (!await settlesWithin(closed.promise, stopKillMs)) {
    throw new Error('Insight Loader child did not close after SIGTERM and SIGKILL.')
  }
}

/** Return whether a promise settles before the specified deadline. */
async function settlesWithin(promise: Promise<undefined>, milliseconds: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => { resolve(false) }, milliseconds)
    timer.unref()
  })
  try {
    return await Promise.race([promise.then(() => true), timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** Narrow object guard for untrusted child-process IPC. */
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Narrow the one IPC result this test consumes, before allowing it into assertions. */
function compositionRecord(value: unknown): value is CompositionObservation {
  return record(value) && Array.isArray(value.bundles) && Array.isArray(value.rejectedBundleChanges)
    && record(value.web) && Array.isArray(value.clientEntries) && typeof value.remoteConfigMounted === 'boolean'
    && record(value.attachmentNormalization) && typeof value.attachmentNormalization.maxPixels === 'number'
    && typeof value.attachmentNormalization.maxDimension === 'number' && typeof value.attachmentNormalization.maxBytes === 'number'
}

it.skipIf(process.env.DSH_EXAMPLE_MODE !== 'lib' || !builtArtifactsAvailable)(
  'loads the built Insight composition and retries malformed tool arguments once',
  async () => {
    expect(requiredBundleNames).toEqual(INSIGHT_REQUIRED_BUNDLES)
    const loader = await launch('standard')
    await expect(loader.active).resolves.toBeUndefined()
    loader.child.send('observe-insight-composition')
    const observation = await loader.composition

    expect(observation.bundles.map(({
      topLevelPluginEntryId: _entryId,
      topLevelPluginReadOnlyReason: _pluginReason,
      ...bundle
    }) => bundle)).toEqual(requiredBundleNames.map(name => ({
      name,
      readOnlyReason: 'profile-required',
      enabled: true,
    })))
    for (const bundle of observation.bundles) {
      expect(typeof bundle.topLevelPluginEntryId).toBe('string')
      expect(bundle.topLevelPluginReadOnlyReason).toBe('profile-required')
    }
    expect(observation.rejectedBundleChanges).toEqual(requiredBundleNames.map(name => ({
      name,
      disable: { application: 'failed', changed: false, errorCode: 'profile-required' },
      remove: { application: 'failed', changed: false, errorCode: 'profile-required' },
      disablePlugin: { application: 'failed', changed: false, errorCode: 'profile-required' },
    })))
    expect(observation.web).toEqual({ configuredProvider: 'insight-enterprise-search', registeredProvider: true })
    expect(observation.uploadToolRegistered).toBe(true)
    expect(observation.officeToolsRegistered).toBe(true)
    expect(observation.remoteConfigMounted).toBe(false)
    expect(observation.centerUpdateMounted).toBe(true)
    expect(observation.attachmentNormalization).toEqual({
      maxPixels: 16_777_216, maxDimension: 8192, maxBytes: 52_428_800,
    })
    expect(observation.registry).toBe(profileRegistry)
    expect(observation.clientEntries.map(({ contentType: _contentType, ...entry }) => entry)).toEqual(requiredBundleNames
      .filter(id => id !== '@insight-ai/desktop-media-upload-plugin' && id !== '@insight-ai/builtin-skill-extensions').map(id => ({
        id,
        status: 200,
      })))
    expect(observation.builtinSkillExtensions).toContain('Office skill extensions:')
    for (const entry of observation.clientEntries) expect(entry.contentType?.includes('text/javascript')).toBe(true)

    loader.child.send('observe-tool-argument-retry')
    const strictCanvas: unknown = expect.objectContaining({ name: 'canvas_node_edit', strict: true })
    const feedback = { name: 'insight-tool-argument-retry',
      text: 'The previous tool call arguments could not be parsed as JSON. Tool call "insight_retry_probe": Expected \',\' or \'}\' after property value in JSON at position 33 (line 1 column 34). No tools ran in that attempt. Regenerate valid JSON according to the tool schema.' }
    await expect(loader.toolArgumentRetry).resolves.toMatchObject([
      {
        canvasToolsAtRequest: [strictCanvas, strictCanvas, strictCanvas],
        traceIds: [
          expect.stringMatching(/^[0-9a-f-]{36}$/), expect.stringMatching(/^[0-9a-f-]{36}$/), expect.stringMatching(/^[0-9a-f-]{36}$/),
        ],
        feedbackAtRequest: [false, true, false],
        countAtRequest: [0, 0, 1],
        executions: [{ ops: [{ params: { gen_count: 1 } }] }],
        calls: ['call_retry'],
        attempts: 1,
        context: [feedback],
        turnEnd: { kind: 'completed' },
      },
      {
        canvasToolsAtRequest: [strictCanvas, strictCanvas],
        traceIds: [expect.stringMatching(/^[0-9a-f-]{36}$/), expect.stringMatching(/^[0-9a-f-]{36}$/)],
        feedbackAtRequest: [false, true],
        countAtRequest: [0, 0],
        executions: [],
        calls: [],
        attempts: 2,
        context: [feedback],
        turnEnd: { kind: 'error', error: { code: 'INVALID_TOOL_ARGUMENTS' } },
      },
    ])

    const anySession: unknown = expect.any(String)
    expect(loader.notifications).toEqual(['任务已完成', '任务执行失败'].map(title => ({
      kind: 'insight-notification', sessionId: anySession, title, body: '点击打开对应会话',
    })))
    loader.notifications.length = 0
    loader.child.send('observe-recorded-canvas-failure')
    const recorded = await loader.recordedCanvasFailure
    expect(Array.isArray(recorded)).toBe(true)
    if (!Array.isArray(recorded)) throw new Error('Canvas failure observation must be an array')
    const parserPosition: unknown = expect.stringContaining('position 393')
    const parserFeedback: unknown = expect.stringContaining('Tool call "canvas_node_edit": Expected')
    const summary = recorded.map((entry: unknown) => {
      if (!record(entry) || !Array.isArray(entry.requests) || !Array.isArray(entry.writes)
        || !Array.isArray(entry.calls) || !Array.isArray(entry.failures) || !Array.isArray(entry.contexts)
        || !Array.isArray(entry.endings)) throw new Error('Invalid Canvas failure observation')
      const failures: unknown[] = entry.failures
      const requests: unknown[] = entry.requests
      const calls: unknown[] = entry.calls
      const contexts: unknown[] = entry.contexts
      for (const failure of failures) {
        expect(failure).toMatchObject({ reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS',
          message: parserPosition } } })
      }
      for (const request of requests) expect(request).toMatchObject({ strict: true })
      for (const context of contexts) expect(context).toMatchObject({ name: 'insight-tool-argument-retry',
        text: parserFeedback })
      return {
        scenario: entry.scenario, sessionId: entry.sessionId, requests, writes: entry.writes,
        calls, failures, contexts, endings: entry.endings,
      }
    })
    const reminders = loader.notifications.map((notice) => {
      if (!record(notice) || typeof notice.sessionId !== 'string') throw new Error('Invalid notification')
      const session = summary.find(entry => entry.sessionId === notice.sessionId)
      return { scenario: session?.scenario, title: notice.title, body: notice.body }
    })
    expect(reminders).toMatchInlineSnapshot(`
      [
        {
          "body": "点击打开对应会话",
          "scenario": "recovered",
          "title": "任务已完成",
        },
        {
          "body": "点击打开对应会话",
          "scenario": "failed",
          "title": "任务执行失败",
        },
        {
          "body": "点击打开对应会话",
          "scenario": "next-turn",
          "title": "任务执行失败",
        },
        {
          "body": "点击打开对应会话",
          "scenario": "next-turn",
          "title": "任务已完成",
        },
      ]
    `)
    const secondTurnRequests = [{ writes: 0 }, { writes: 1 }, { writes: 2 }, { writes: 2, feedback: true },
      { writes: 2 }, { writes: 2, feedback: true }, { writes: 3 }]
    expect(summary).toMatchObject([
      { scenario: 'recovered', requests: [{ writes: 0 }, { writes: 1 }, { writes: 2 }, { writes: 2, feedback: true }, { writes: 3 }],
        writes: [{ expectedVersion: '0' }, { expectedVersion: '1' }, { expectedVersion: '2' }],
        calls: [{ id: 'canvas_call_0' }, { id: 'canvas_call_1' }, { id: 'canvas_call_3' }], failures: [{}], contexts: [{}],
        endings: [{ kind: 'completed' }] },
      { scenario: 'failed', requests: [{ writes: 0 }, { writes: 1 }, { writes: 2 }, { writes: 2, feedback: true }],
        writes: [{ expectedVersion: '0' }, { expectedVersion: '1' }],
        calls: [{ id: 'canvas_call_0' }, { id: 'canvas_call_1' }], failures: [{}, {}], contexts: [{}],
        endings: [{ kind: 'error', error: { code: 'INVALID_TOOL_ARGUMENTS' } }] },
      { scenario: 'next-turn', requests: secondTurnRequests,
        writes: [{ expectedVersion: '0' }, { expectedVersion: '1' }, { expectedVersion: '2' }],
        calls: [{ id: 'canvas_call_0' }, { id: 'canvas_call_1' }, { id: 'canvas_call_5' }], failures: [{}, {}, {}],
        contexts: [{}, {}], endings: [{ kind: 'error', error: { code: 'INVALID_TOOL_ARGUMENTS' } }, { kind: 'completed' }] },
    ])
  },
  45_000,
)

it.skipIf(process.env.DSH_EXAMPLE_MODE !== 'lib' || !builtArtifactsAvailable)(
  'streams a Qwen tool conversation and lists it with both skill inventories after restarting with a legacy profile',
  async () => {
    const loader = await launch('qwen-default')
    await loader.active
    loader.child.send('observe-model-selection')
    const selected = { provider: 'yinsai-gateway', model: 'qwen38-flash-next' }
    const resultText: unknown = expect.stringContaining('item-7')
    await expect(loader.modelSelection).resolves.toEqual({
      catalog: ['deepseek-flash', 'qwen38-flash-next'],
      reasoningDefaults: { 'deepseek-flash': 'high', 'qwen38-flash-next': 'high' },
      initialDefault: { provider: 'yinsai-gateway', model: 'qwen38-flash-next' },
      selected,
      restored: selected,
      requests: [
        { model: selected.model, effort: 'high' },
        { model: selected.model, effort: 'high', callId: 'call_qwen_lookup', toolResultId: 'call_qwen_lookup',
          resultText },
      ],
      executions: [{ id: 7 }],
      finalText: 'Found item seven.',
      turnEnd: { kind: 'completed' },
    })
    await expect(loader.request).resolves.toMatch(/^[0-9a-f-]{36}$/iu)

    await stop(loader.child)
    const patch = join(loader.profile, 'cordis.patch.yml')
    const legacy = JSON.stringify([{
      id: 'insight-desktop-integration',
      name: pathToFileURL(join(loader.profile, 'node_modules/@insight-ai/desktop-integration/lib/index.js')).href,
      config: {
        gatewayDefaultModel: true, modelSelection: { ...selected, reasoningEffort: 'low' },
        serviceEnvironment: 'test', requestTimeoutMs: 10_000, skillProxyMaxActiveRequests: 8,
        skillProxyMaxBufferedRequestBytes: 16_777_216, skillProxyRequestTimeoutMs: 1_250_000,
      },
    }, { insert: [{ id: 'insight-loader-observer', name: observer }] }]) + '\n'
    await writeFile(patch, legacy)
    const restarted = startProfile(loader.root)
    await restarted.active
    restarted.child.send('observe-insight-composition')
    await expect(restarted.composition).resolves.toMatchObject({
      visibleSessions: 1, installedSkills: 0, customSkills: 0, defaultModel: { ...selected, reasoningEffort: 'low' },
    })
    expect(await readFile(patch, 'utf8')).toBe(legacy)
  },
  45_000,
)
