/** Observe the built Insight composition after the real profile Loader activates it. */
import { readFile } from 'node:fs/promises'
export const inject = ['attachments', 'insightAccount', 'llm', 'pluginManager', 'web', 'clientModules', 'agents', 'tools',
  'systemPrompt', 'sessionController', 'modelController', 'sessions', 'agentDefaultModel']

const requiredBundleNames = [
  '@insight-ai/desktop-integration',
  '@insight-ai/desktop-canvas-plugin',
  '@insight-ai/desktop-media-upload-plugin',
  '@insight-ai/session-share',
  'dsh-memory-evolve',
  'dsh-prompt-enhance',
  '@insight-ai/skill-center',
  '@insight-ai/product-analytics',
  '@insight-ai/builtin-skill-extensions',
]

/**
 * Read the protected composition through the live services without starting an external business request.
 * @param {import('@deepseek-ai/cordis').Context} ctx - the loaded profile context.
 * @returns {Promise<object>} the observed runtime inventory and management results.
 */
async function observeComposition(ctx) {
  const listedBundles = await ctx.pluginManager.listBundles()
  const plugins = await ctx.pluginManager.listPlugins()
  const registries = await ctx.pluginManager.registries()
  const prompt = await ctx.systemPrompt.assemble()
  const bundles = requiredBundleNames.map((name) => {
    const bundle = listedBundles.find(candidate => candidate.name === name)
    const row = bundle?.rows[0]
    const plugin = row?.entryId === undefined ? undefined : plugins.find(candidate => candidate.entryId === row.entryId)
    return {
      name,
      readOnlyReason: bundle?.readOnlyReason,
      enabled: bundle?.enabled === true,
      topLevelPluginEntryId: plugin?.entryId,
      topLevelPluginReadOnlyReason: plugin?.readOnlyReason,
    }
  })
  const rejectedBundleChanges = []
  for (const bundle of bundles) {
    const entryId = bundle.topLevelPluginEntryId
    rejectedBundleChanges.push({
      name: bundle.name,
      disable: changeObservation(await ctx.pluginManager.setBundleEnabled(bundle.name, false)),
      remove: changeObservation(await ctx.pluginManager.removeBundle(bundle.name)),
      disablePlugin: entryId === undefined
        ? { application: 'missing-entry', changed: false, errorCode: undefined }
        : changeObservation(await ctx.pluginManager.setPluginEnabled(entryId, false)),
    })
  }

  const graph = ctx.clientModules.graph()
  const clientEntries = []
  for (const id of requiredBundleNames.filter(name => name !== '@insight-ai/desktop-media-upload-plugin' && name !== '@insight-ai/builtin-skill-extensions')) {
    const entry = graph.entries.find(candidate => candidate.id === id)
    if (entry === undefined) {
      clientEntries.push({ id, status: 404, contentType: null })
      continue
    }
    const response = await ctx.clientModules.fetchBundle(new Request(new URL(entry.url, 'http://insight.test/')))
    clientEntries.push({ id, status: response.status, contentType: response.headers.get('content-type') })
  }

  const signal = new AbortController().signal
  const { items } = await ctx.sessionController.list({}, signal)
  return {
    visibleSessions: items.filter(item => !item.blank && !item.agentAvailable).length,
    installedSkills: (await ctx.get('insightPlatformSkills').listInstalled()).skills.length,
    customSkills: (await ctx.get('insightSkillInventory').listCustom(signal)).entries.length,
    defaultModel: ctx.agentDefaultModel.currentSelection(),
    bundles,
    rejectedBundleChanges,
    web: {
      configuredProvider: ctx.web.config.searchProvider.get(),
      registeredProvider: ctx.web.searchProviders.has('insight-enterprise-search'),
    },
    uploadToolRegistered: ctx.tools.get('upload_attachment')?.name === 'upload_attachment',
    officeToolsRegistered: ['pdf_extract_text', 'office_render_pptx'].every(name => ctx.tools.get(name)?.name === name),
    registry: registries.registry,
    clientEntries,
    builtinSkillExtensions: prompt.contexts.find(context => context.name === 'insight-builtin-skill-extensions')?.text,
    remoteConfigMounted: ctx.get('remoteConfig') !== undefined,
    centerUpdateMounted: ctx.get('insightCenterUpdate') !== undefined,
    attachmentNormalization: ctx.attachments.normalizationPolicy,
  }
}

/** Reduce a plugin manager change outcome to the facts the parent process asserts. */
function changeObservation(change) {
  return {
    application: change.application,
    changed: change.changed,
    errorCode: change.error?.code,
  }
}

/** Select Qwen through the Host controller, resume the session and reply through its real Agent loop. */
async function observeModelSelection(ctx) {
  const provider = 'yinsai-gateway'
  const sessionId = crypto.randomUUID()
  const initialDefault = ctx.agentDefaultModel.currentSelection()
  const group = (await ctx.modelController.catalog()).groups.find(group => group.id === provider)
  if (group === undefined) throw new Error('Insight Gateway is missing from the browser model catalog')
  const catalog = group.models.map(model => model.id).sort()
  const reasoningDefaults = Object.fromEntries(group.models.map(model => [model.id, model.reasoning?.defaultEffort]))
  const initialRoute = { provider, model: 'deepseek-flash' }
  const initial = await ctx.agents.create({ sessionId, meta: { cwd: process.cwd() }, agentOptions: initialRoute })
  let selected
  try {
    selected = (await ctx.sessionController.selectModel({
      sessionId, provider, model: 'qwen38-flash-next',
    })).selected
    await ctx.sessions.flush(initial.agent.session)
  } finally {
    await initial.dispose()
  }

  const resumed = await ctx.agents.resume({ resumeSessionId: sessionId, agentOptions: initialRoute })
  const { agent } = resumed
  const name = 'insight_qwen_lookup'
  const callId = 'call_qwen_lookup'
  const executions = []
  const requests = []
  const unregister = agent.ctx.tools.register({
    name, description: 'Look up a numbered fixture item.',
    parameters: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute(args) {
      executions.push(args)
      return `item-${args.id}`
    },
  })
  const originalFetch = globalThis.fetch
  try {
    const restored = agent.model.current()
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init)
      if (request.url !== 'https://gapi-test.insight-aigc.com/insight-harness-llm-gateway/v1/chat/completions') {
        throw new Error('Unexpected URL in isolated Qwen model fixture')
      }
      const body = await request.json()
      const main = body.tools?.some(tool => tool.function?.name === name)
      const first = main && requests.length === 0
      if (main) {
        const call = body.messages.flatMap(message => message.tool_calls ?? []).find(tool => tool.function.name === name)
        const result = body.messages.findLast(message => message.role === 'tool')
        const resultText = Array.isArray(result?.content)
          ? result.content.filter(block => block.type === 'text').map(block => block.text).join('')
          : result?.content
        requests.push({ model: body.model, effort: body.reasoning_effort, callId: call?.id,
          toolResultId: result?.tool_call_id, resultText })
      }
      const frame = (delta, finish_reason = null) => ({
        id: 'chatcmpl-qwen-fixture', model: body.model, object: 'chat.completion.chunk', created: 0,
        choices: [{ index: 0, delta, finish_reason }],
      })
      const frames = first ? [
        frame({ role: 'assistant', tool_calls: [{ index: 0, id: callId, type: 'function',
          function: { name, arguments: '{"id":' } }] }),
        frame({ tool_calls: [{ index: 0, function: { arguments: '7}' } }] }),
        frame({}, 'tool_calls'),
      ] : [frame({ role: 'assistant', content: main ? 'Found item seven.' : 'Fixture title' }), frame({}, 'stop')]
      return new Response(frames.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    agent.followup({ id: crypto.randomUUID(), role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: 'Look up item 7.' }] })
    await agent.whenIdle()
    const events = agent.session.snapshotEvents()
    const final = events.findLast(event => event.type === 'assistant/message')?.data.message
    return { catalog, reasoningDefaults, initialDefault, selected, restored, requests, executions,
      finalText: final?.content.filter(block => block.type === 'text').map(block => block.text).join(''),
      turnEnd: events.findLast(event => event.type === 'turn/end')?.data.reason }
  } finally {
    globalThis.fetch = originalFetch
    unregister()
    await resumed.dispose()
  }
}

/** Replay malformed Gateway replies through the loaded Agent and capture its request history and tool effects. */
async function observeToolArgumentRetry(ctx) {
  await ctx.llm.listModels('yinsai-gateway')
  const name = 'insight_retry_probe'
  const good = '{"ops":[{"params":{"gen_count":1}}]}'
  const malformed = good.replace('}}]', '}]')
  const gateway = 'https://gapi-test.insight-aigc.com/insight-harness-llm-gateway/v1/chat/completions'
  const results = []
  let executions = []
  const unregister = ctx.tools.register({
    name,
    description: 'Record a test write.',
    parameters: { type: 'object', properties: { ops: { type: 'array' } }, required: ['ops'] },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute(args) { executions.push(args); return 'recorded' },
  })
  const fetch = globalThis.fetch
  try {
    for (const retrySucceeds of [true, false]) {
      const requests = []
      const traceIds = []
      const countAtRequest = []
      executions = []
      globalThis.fetch = async (input, init) => {
        if (String(input instanceof Request ? input.url : input) !== gateway) return fetch(input, init)
        const request = JSON.parse(init.body)
        const call = (index, id, args) => ({ index, id, type: 'function', function: { name, arguments: args } })
        const replies = [
          [call(0, 'call_sibling', good), call(1, 'call_invalid', malformed)],
          [call(0, 'call_retry', retrySucceeds ? good : malformed)],
        ]
        let calls
        if (request.tools?.some(tool => tool.function?.name === name)) {
          requests.push(request)
          traceIds.push(new Headers(init.headers).get('traceid'))
          countAtRequest.push(executions.length)
          calls = replies[requests.length - 1]
        }
        const chunk = (delta, finish_reason) => ({ id: 'chatcmpl-fixture', model: 'deepseek-flash',
          object: 'chat.completion.chunk', created: 0, choices: [{ index: 0, delta, finish_reason }] })
        const frames = [
          chunk(calls ? { role: 'assistant', tool_calls: calls } : { role: 'assistant', content: 'Done.' }, null),
          chunk({}, calls ? 'tool_calls' : 'stop'),
        ]
        return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      const handle = await ctx.agents.create({
        sessionId: crypto.randomUUID(),
        meta: { cwd: process.cwd() },
        agentOptions: { provider: 'yinsai-gateway', model: 'deepseek-flash' },
      })
      const { agent } = handle
      const events = []
      const observe = ctx.on('session/event', (session, event) => {
        if (session === agent.session) events.push(event)
      }, { global: true })
      try {
        agent.followup({ id: crypto.randomUUID(), role: 'user', source: { kind: 'user' },
          content: [{ type: 'text', text: 'Record one test write.' }] })
        await agent.whenIdle()
        results.push({
          traceIds,
          canvasToolsAtRequest: requests.map(request => request.tools?.find(tool => tool.function?.name === 'canvas_node_edit')?.function),
          feedbackAtRequest: requests.map(request => {
            const content = request.messages.map(message => JSON.stringify(message.content)).findLast(value =>
              value?.includes('describes your current session') || value?.includes('Current runtime context'))
            return content?.includes(name) && content.includes('No tools ran in that attempt') || false
          }),
          countAtRequest,
          executions,
          calls: events.filter(event => event.type === 'tool/call').map(event => event.data.callId),
          attempts: events.filter(event => event.type === 'assistant/attempt').length,
          context: events.filter(event => event.type === 'user/message' && event.data.source.kind === 'runtime-context')
            .flatMap(event => event.data.source.sections ?? []).filter(section => section.name === 'insight-tool-argument-retry'),
          turnEnd: events.findLast(event => event.type === 'turn/end')?.data.reason,
        })
      } finally {
        observe()
        await handle.dispose()
      }
    }
  } finally {
    globalThis.fetch = fetch
    unregister()
  }
  return results
}

/** Replay the recorded Canvas argument failure without making a remote Canvas write. */
async function observeRecordedCanvasFailure(ctx) {
  await ctx.llm.listModels('yinsai-gateway')
  const bad = JSON.parse(await readFile(new URL('./canvas-malformed-arguments.json', import.meta.url), 'utf8'))
  if (bad.length !== 395) throw new Error('Recorded Canvas arguments changed')
  const corrected = `${bad.slice(0, -2)}}${bad.slice(-2)}`
  const makeAdd = (version, title) => JSON.stringify({ canvasId: '105214', expectedVersion: version,
    ops: [{ op: 'add', node: { type: 'text', changes: { title, text: title } } }] })
  const gateway = 'https://gapi-test.insight-aigc.com/insight-harness-llm-gateway/v1/chat/completions'
  const fetch = globalThis.fetch
  const results = []
  try {
    for (const scenario of ['recovered', 'failed', 'next-turn']) {
      const handle = await ctx.agents.create({ sessionId: crypto.randomUUID(), meta: { cwd: process.cwd() },
        agentOptions: { provider: 'yinsai-gateway', model: 'deepseek-flash' } })
      const { agent } = handle
      const original = ctx.tools.get('canvas_node_edit')
      if (!original) throw new Error('Canvas node tool is not registered')
      const writes = [], requests = [], events = []
      const unregister = agent.ctx.tools.register({ ...original, async execute(args) {
        const expectedVersion = String(writes.length)
        if (args.expectedVersion !== expectedVersion) throw new Error(`unexpected Canvas version ${args.expectedVersion}`)
        writes.push(args)
        return JSON.stringify({ status: 'saved', canvasId: args.canvasId, version: String(writes.length) })
      } })
      const observe = ctx.on('session/event', (session, event) => {
        if (session === agent.session) events.push(event)
      }, { global: true })
      try {
        globalThis.fetch = async (input, init) => {
          if (String(input instanceof Request ? input.url : input) !== gateway) return fetch(input, init)
          const request = JSON.parse(init.body)
          if (!request.tools?.some(tool => tool.function?.name === 'canvas_node_edit')) {
            return new Response('data: {"id":"title","choices":[{"index":0,"delta":{"content":"Canvas test"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
              headers: { 'content-type': 'text/event-stream' },
            })
          }
          const index = requests.length
          requests.push({ strict: request.tools?.find(tool => tool.function?.name === 'canvas_node_edit')?.function?.strict,
            feedback: (() => {
              const content = request.messages.map(message => JSON.stringify(message.content)).findLast(value =>
                value?.includes('describes your current session') || value?.includes('Current runtime context'))
              return content?.includes('canvas_node_edit') && content.includes('No tools ran in that attempt') || false
            })(),
            writes: writes.length })
          const responses = [makeAdd('0', 'T1'), makeAdd('1', 'T3'), bad,
            scenario === 'recovered' ? corrected : bad,
            ...(scenario === 'next-turn' ? [bad, corrected] : [])]
          const argumentsText = responses[index]
          const chunk = (delta, finish_reason) => ({ id: 'chatcmpl-recorded-canvas', model: 'deepseek-flash',
            object: 'chat.completion.chunk', created: 0, choices: [{ index: 0, delta, finish_reason }] })
          const frames = argumentsText === undefined
            ? [chunk({ role: 'assistant', content: 'Done.' }, null), chunk({}, 'stop')]
            : [chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `canvas_call_${index}`, type: 'function',
              function: { name: 'canvas_node_edit', arguments: argumentsText.slice(0, -2) } }] }, null),
            chunk({ tool_calls: [{ index: 0, function: { arguments: argumentsText.slice(-2) } }] }, null),
            chunk({}, 'tool_calls')]
          return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          })
        }
        const followup = async () => {
          agent.followup({ id: crypto.randomUUID(), role: 'user', source: { kind: 'user' },
            content: [{ type: 'text', text: 'Save the Canvas text.' }] })
          await agent.whenIdle()
        }
        await followup()
        if (scenario === 'next-turn') await followup()
        results.push({ scenario, sessionId: agent.session.id, requests, writes,
          calls: events.filter(event => event.type === 'tool/call').map(event => ({ id: event.data.callId, turn: event.data.turn })),
          failures: events.filter(event => event.type === 'assistant/attempt').map(event => ({
            turn: event.data.turn, reason: event.data.stream.findLast(item => item.type === 'chunk' && item.chunk.type === 'finish')?.chunk.reason,
          })),
          contexts: events.filter(event => event.type === 'user/message' && event.data.source.kind === 'runtime-context')
            .flatMap(event => event.data.source.sections ?? []).filter(section => section.name === 'insight-tool-argument-retry'),
          endings: events.filter(event => event.type === 'turn/end').map(event => event.data.reason),
        })
      } finally {
        globalThis.fetch = fetch
        observe()
        unregister()
        await handle.dispose()
      }
    }
  } finally {
    globalThis.fetch = fetch
  }
  return results
}

/**
 * Receive explicit parent test commands after the complete profile reaches its ready state.
 * @param {import('@deepseek-ai/cordis').Context} ctx - the loaded profile context.
 * @returns {void}
 */
export function apply(ctx) {
  if (process.send === undefined || !process.connected) {
    throw new Error('The real Loader observer requires a connected IPC parent.')
  }

  const receive = message => {
    if (message === 'stop') {
      process.emit('SIGTERM')
      return
    }
    if (message === 'observe-model-selection') {
      void observeModelSelection(ctx).then(
        observation => { process.send?.({ kind: 'insight-loader-model-selection', observation }) },
        error => { process.send?.({ kind: 'insight-loader-error', message: String(error) }) },
      )
      return
    }
    if (message === 'observe-insight-composition') {
      void observeComposition(ctx).then(
        observation => { process.send?.({ kind: 'insight-loader-composition', observation }) },
        error => { process.send?.({ kind: 'insight-loader-error', message: String(error) }) },
      )
    }
    if (message === 'observe-tool-argument-retry') {
      void observeToolArgumentRetry(ctx).then(
        observation => { process.send?.({ kind: 'insight-loader-tool-argument-retry', observation }) },
        error => { process.send?.({ kind: 'insight-loader-error', message: String(error) }) },
      )
    }
    if (message === 'observe-recorded-canvas-failure') {
      void observeRecordedCanvasFailure(ctx).then(
        observation => { process.send?.({ kind: 'insight-loader-recorded-canvas-failure', observation }) },
        error => { process.send?.({ kind: 'insight-loader-error', message: String(error) }) },
      )
    }
  }

  ctx.effect(() => {
    process.on('message', receive)
    process.send?.({ kind: 'insight-loader-active' })
    return () => { process.off('message', receive) }
  })
}
