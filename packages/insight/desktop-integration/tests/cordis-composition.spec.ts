/** Insight's bundle overlay over the shipped Desktop profile rows. */
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Integration from '../src/index.ts'

const suppressed = [
  'entry-customization',
  'ui-brand-official',
  'ui-settings-account',
  'ui-account-notifications',
  'product-analytics',
  'desktop-product-telemetry',
  'deepseek-account',
  'llm-deepseek-account',
  'llm-deepseek',
  'llm-pi-ai',
  'ui-settings-models',
  'ui-settings-session-log',
] as const

const basePatch = fileURLToPath(new URL('../../../bundle/base/cordis.patch.yml', import.meta.url))
const webPatch = fileURLToPath(new URL('../../../bundle/web-app/cordis.patch.yml', import.meta.url))
const desktopHostPatch = fileURLToPath(new URL('../../../../apps/desktop-host/cordis.patch.yml', import.meta.url))
const insightPatch = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))
const mediaUploadPatch = fileURLToPath(new URL('../../media-upload/cordis.patch.yml', import.meta.url))
const insightEntry = pathToFileURL(fileURLToPath(new URL('../lib/index.js', import.meta.url))).href
const productRequiredBundles = [
  '@insight-ai/desktop-integration',
  '@insight-ai/desktop-canvas-plugin',
  'dsh-memory-evolve',
  'dsh-prompt-enhance',
]

let context: Context | undefined
beforeEach(() => {
  vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', 'test')
  vi.stubEnv('DSH_PRODUCT_REQUIRED_BUNDLES', JSON.stringify(productRequiredBundles))
})
afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  vi.unstubAllEnvs()
})

function composedInsightEntries() {
  return composeEntries([
    loadOverlayPatches('insight-composition', basePatch),
    loadOverlayPatches('insight-composition', webPatch),
    loadOverlayPatches('insight-composition', desktopHostPatch),
    loadOverlayPatches('insight-composition', insightPatch),
  ])
}

describe('Insight Desktop profile composition', () => {
  it.each([
    ['test', []],
    ['production', ['game-ai-editor-videoassets-test.oss-cn-guangzhou.aliyuncs.com']],
  ] as const)('configures image-layering result hosts in %s', async (environment, expectedHosts) => {
    vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', environment)
    const entries = composeEntries([loadOverlayPatches('media-upload-composition', mediaUploadPatch)])
    const mediaUpload = entries.find(entry => entry.id === 'insight-media-upload')
    if (!mediaUpload) throw new Error('Insight media upload bundle row is missing.')
    context = new Context()
    context.baseUrl = 'file:///'
    await context.plugin(Loader).await()
    let loadedConfig: unknown
    context.loader.builtins.mediaUploadProbe = {
      name: 'mediaUploadProbe', inject: [],
      apply(_ctx: Context, config: unknown) { loadedConfig = config },
    }
    await context.loader.root.update([{ ...mediaUpload, name: 'cordis:mediaUploadProbe' }])
    expect(loadedConfig).toEqual({ serviceEnvironment: environment, generationResultHosts: expectedHosts })
  })

  it.each(['imageOffloadCountQuantum', 'skillProxyMaxActiveRequests', 'skillProxyMaxBufferedRequestBytes', 'skillProxyRequestTimeoutMs'])(
    'rejects fractional %s before mounting business services', (field) => {
      const config = {
        requestTimeoutMs: 10_000, imageOffloadCountQuantum: 10, serviceEnvironment: 'test' as const, skillProxyMaxActiveRequests: 8,
        skillProxyMaxBufferedRequestBytes: 16_777_216, skillProxyRequestTimeoutMs: 1_250_000,
      }
      expect(Integration.Config(config)).toMatchObject(config)
      expect(() => Integration.Config({ ...config, [field]: 1.5 })).toThrow()
    },
  )

  const saved = {
    requestTimeoutMs: 10_000, serviceEnvironment: 'test' as const,
    skillProxyMaxActiveRequests: 8, skillProxyMaxBufferedRequestBytes: 16_777_216, skillProxyRequestTimeoutMs: 1_250_000,
  }

  it('reads the model refresh interval in seconds and ignores the retired millisecond field', () => {
    expect(Integration.Config(saved).modelCatalogRefreshSeconds).toBe(300)
    for (const modelCatalogRefreshMs of [60_000, 300_000]) {
      const legacy = { ...saved, modelCatalogRefreshMs }
      expect(Integration.Config(legacy).modelCatalogRefreshSeconds).toBe(300)
      expect(Integration.Config({ ...legacy, modelCatalogRefreshSeconds: 60 }).modelCatalogRefreshSeconds).toBe(60)
    }
  })

  it('accepts only whole seconds that fit the Host timer', () => {
    for (const modelCatalogRefreshSeconds of [1, 2_147_483]) {
      expect(Integration.Config({ ...saved, modelCatalogRefreshSeconds }).modelCatalogRefreshSeconds).toBe(modelCatalogRefreshSeconds)
    }
    for (const modelCatalogRefreshSeconds of [0, -1, 1.5, 2_147_484]) {
      expect(() => Integration.Config({ ...saved, modelCatalogRefreshSeconds })).toThrow()
    }
  })

  it('uses the bundle image limit step for saved profiles and respects explicit overrides', () => {
    expect(Integration.Config(saved).imageOffloadCountQuantum).toBe(10)
    expect(Integration.Config({ ...saved, imageOffloadCountQuantum: 4 }).imageOffloadCountQuantum).toBe(4)
    expect(() => Integration.Config({ ...saved, imageOffloadCountQuantum: 0 })).toThrow()
  })

  it('rejects an image offload step greater than the request image count limit', () => {
    expect(() => Integration.Config({
      requestTimeoutMs: 10_000, imageOffloadCountQuantum: 51, serviceEnvironment: 'test',
      skillProxyMaxActiveRequests: 8, skillProxyMaxBufferedRequestBytes: 16_777_216, skillProxyRequestTimeoutMs: 1_250_000,
    })).toThrow()
  })

  it('exports exactly the Cordis entrypoint required by its bundle row', () => {
    expect(Object.keys(Integration).sort()).toEqual(['Config', 'apply', 'inject', 'name'])
    expect(Integration.inject).toEqual(['llm', 'web', 'shellEnv'])
  })

  it('keeps the upstream profile untouched until the Insight bundle layer applies', () => {
    const upstream = composeEntries([
      loadOverlayPatches('upstream-composition', basePatch),
      loadOverlayPatches('upstream-composition', webPatch),
      loadOverlayPatches('upstream-composition', desktopHostPatch),
    ])
    for (const id of suppressed) expect(upstream.find(entry => entry.id === id)?.disabled).not.toBe(true)
    expect(upstream.find(entry => entry.id === 'remote-config')?.disabled).toBe(false)
  })

  it('applies product image limits to new and saved profiles while allowing explicit overrides', () => {
    const entries = composedInsightEntries()
    expect(entries.find(entry => entry.id === 'attachment-local')?.config).toEqual({
      normalizedImageMaxPixels: 16_777_216, normalizedImageMaxBytes: 52_428_800,
    })
    const savedProfile = composeEntries([
      [{ insert: entries }],
      [{ id: 'attachment-local', config: { normalizedImageMaxPixels: 1024, normalizedImageMaxBytes: 4096 } }],
    ])
    expect(savedProfile.find(entry => entry.id === 'attachment-local')?.config).toEqual({
      normalizedImageMaxPixels: 1024, normalizedImageMaxBytes: 4096,
    })
    const upstream = composeEntries([loadOverlayPatches('upstream-images', basePatch)])
    expect(upstream.find(entry => entry.id === 'attachment-local')?.config).toBeUndefined()
  })

  it('loads Insight while leaving every upstream account, brand, and telemetry row disabled', async () => {
    const entries = composedInsightEntries()
    const integration = entries.find(entry => entry.id === 'insight-desktop-integration')
    expect(integration).toMatchObject({
      name: insightEntry,
      config: {
        gatewayDefaultModel: true,
        modelSelection: {},
        requestTimeoutMs: 10_000,
        modelCatalogRefreshSeconds: 300,
        imageOffloadCountQuantum: 10,
        skillProxyMaxActiveRequests: 8,
        skillProxyMaxBufferedRequestBytes: 16_777_216,
        skillProxyRequestTimeoutMs: 1_250_000,
      },
    })
    expect(integration?.disabled).not.toBe(true)
    expect(entries.find(entry => entry.id === 'agent-default-model')).toMatchObject({ disabled: true })
    expect(entries.find(entry => entry.id === 'session-log-deepseek')?.config).toEqual({ enabled: false })
    expect(entries.find(entry => entry.id === 'remote-config')?.disabled).toBe(true)
    expect(entries.find(entry => entry.id === 'web')?.config).toMatchObject({
      searchProvider: 'insight-enterprise-search', fetchProvider: 'http',
    })
    expect(entries.find(entry => entry.id === 'plugin-manager')?.config ?? {}).not.toHaveProperty('requiredBundles')
    for (const id of suppressed) expect(entries.find(entry => entry.id === id)?.disabled).toBe(true)

    context = new Context()
    context.baseUrl = 'file:///'
    await context.plugin(Loader).await()
    expect('default' in Integration).toBe(false)
    expect(context.loader.unwrapExports(Integration)).toBe(Integration)
    // Desktop Main owns the real IPC channel and is not present in a Vitest
    // worker. The real export normalization above guards the shipping entry;
    // this stand-in isolates composition from the process transport.
    context.loader.builtins.insight = {
      name: Integration.name,
      inject: [],
      Config: Integration.Config,
      apply(ctx: Context) { ctx.provide('insightIntegrationLoaded', true) },
    }
    await context.loader.root.update(entries
      .filter(entry => entry.id === 'insight-desktop-integration' || suppressed.includes(entry.id as typeof suppressed[number]))
      .map(entry => entry.id === 'insight-desktop-integration' ? { ...entry, name: 'cordis:insight' } : entry))
    await context.loader.await()

    expect(context.get('insightIntegrationLoaded')).toBe(true)
    expect(context.get('deepseekAccount')).toBeUndefined()
    expect(context.get('productAnalytics')).toBeUndefined()
    for (const id of suppressed) {
      const entry = context.loader.resolve(id)
      expect(entry.disabled).toBe(true)
      expect(entry.fiber).toBeUndefined()
    }
  })
})
