/** Insight default selection reads the Gateway directory and persists within its profile entry. */
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Schema from '@deepseek-ai/schemastery'
import { LlmError, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installInsightDefaultModel, type SavedModelSelection } from '../src/default-model.ts'

async function fixture(saved: SavedModelSelection = {}, known = ['first', 'saved', 'legacy-alias'], legacy?: SavedModelSelection) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Loader)
  let models = [...known]
  let efforts = true
  const adapter = {
    async listModels() { return models.map(id => ({ id })) },
    defaultModelId(id?: string) {
      if (models.length === 0) throw new LlmError('模型网关没有可用模型', 'UNKNOWN_MODEL')
      return id !== undefined && models.includes(id) ? id : models[0]!
    },
    supportsReasoningEffort() { return efforts },
  }
  ctx.loader.builtins.insightDefaultTest = {
    name: 'insightDefaultTest',
    Config: Schema.object({
      marker: Schema.string().required(),
      modelSelection: Schema.object({ provider: Schema.string(), model: Schema.string(), reasoningEffort: Schema.string() }).volatile(),
    }),
    async apply(owner: Context, config: { modelSelection: { get(): SavedModelSelection } }) {
      await installInsightDefaultModel(owner, owner, adapter as never, config.modelSelection)
    },
  }
  await ctx.loader.root.update([
    { id: 'agent-default-model', name: 'unloaded', disabled: true, config: legacy ?? {} },
    { id: 'insight-test', name: 'cordis:insightDefaultTest', config: { marker: 'keep', modelSelection: saved } },
  ])
  await ctx.loader.await()
  const entry = ctx.loader.resolve('insight-test')
  return { ctx, entry, setModels: (value: string[]) => { models = value }, setEfforts: (value: boolean) => { efforts = value } }
}

it('selects the first discovered model and retains a valid legacy preference', async () => {
  const fresh = await fixture()
  expect(fresh.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'yinsai-gateway', model: 'first' })
  const legacy = await fixture({}, undefined, { provider: 'yinsai-gateway', model: 'legacy-alias', reasoningEffort: 'high' })
  expect(legacy.ctx.agentDefaultModel.currentSelection()).toEqual({
    provider: 'yinsai-gateway', model: 'legacy-alias', reasoningEffort: 'high',
  })
})

it('rechecks the account catalog and restores the saved preference when access returns', async () => {
  const { ctx, entry, setModels } = await fixture({ provider: 'yinsai-gateway', model: 'removed', reasoningEffort: 'high' })
  expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'yinsai-gateway', model: 'first' })
  setModels(['replacement'])
  expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'yinsai-gateway', model: 'replacement' })
  setModels(['replacement', 'removed'])
  expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'yinsai-gateway', model: 'removed', reasoningEffort: 'high' })
  await entry.update({ config: { marker: 'keep', modelSelection: { provider: 'yinsai-gateway', model: 'replacement' } } })
  expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'yinsai-gateway', model: 'replacement' })
})

it('preserves unrelated configuration and serializes saves after a failed write', async () => {
  const { ctx, entry } = await fixture()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const calls: string[] = []
  const edit = vi.fn().mockImplementationOnce(async () => {
    calls.push('failed')
    entered.resolve(undefined)
    await release.promise
    throw new Error('read only')
  }).mockImplementation(async (_entry, change: (current: Record<string, unknown>) => Record<string, unknown>) => {
    calls.push('saved')
    const next = change(entry.options.config as Record<string, unknown>)
    expect(next.marker).toBe('keep')
    await entry.update({ config: next })
  })
  ctx.provide('configEditor', { edit } as never)
  const first = ctx.agentDefaultModel.saveSelection({ provider: 'yinsai-gateway', model: 'saved' })
  const rejected = expect(first).rejects.toThrow('read only')
  const second = ctx.agentDefaultModel.saveSelection({ provider: 'yinsai-gateway', model: 'legacy-alias', reasoningEffort: ReasoningEffortId('high') })
  onTestFinished(async () => { release.resolve(undefined); await Promise.allSettled([first, second]) })
  await entered.promise
  expect(calls).toEqual(['failed'])
  release.resolve(undefined)
  await rejected
  await second
  expect(calls).toEqual(['failed', 'saved'])
  expect(entry.options.config).toEqual({ marker: 'keep', modelSelection: {
    provider: 'yinsai-gateway', model: 'legacy-alias', reasoningEffort: 'high',
  } })
  expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'yinsai-gateway', model: 'legacy-alias', reasoningEffort: 'high' })
})

it('accepts an explicit saved choice even when it matches an unavailable startup preference', async () => {
  const prior = { provider: 'yinsai-gateway', model: 'removed', reasoningEffort: 'high' }
  const { ctx, entry, setModels } = await fixture(prior)
  expect(ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'yinsai-gateway', model: 'first' })
  setModels(['first', 'removed'])
  ctx.provide('configEditor', { async edit(_entry: unknown, change: (current: Record<string, unknown>) => Record<string, unknown>) {
    expect(change(entry.options.config as Record<string, unknown>)).toEqual({ marker: 'keep', modelSelection: prior })
  } } as never)
  await ctx.agentDefaultModel.saveSelection({ ...prior, reasoningEffort: ReasoningEffortId('high') })
  expect(ctx.agentDefaultModel.currentSelection()).toEqual(prior)
})

it('does not expose a default when the directory has no suitable model', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const adapter = { async listModels() { return [] }, defaultModelId() { throw new LlmError('模型网关没有可用模型', 'UNKNOWN_MODEL') } }
  await expect(installInsightDefaultModel(ctx, ctx, adapter as never, { get: () => ({}) })).rejects.toThrow('模型网关没有可用模型')
  expect(ctx.get('agentDefaultModel')).toBeUndefined()
})
