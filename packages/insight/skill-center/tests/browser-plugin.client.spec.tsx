// @vitest-environment jsdom
/** Skill market interactions through its registered page and shell feedback host. */
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { RemoteMock, ok, openStream } from '@deepseek-ai/dsh-remote-mock'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { InsightSkillId, PlatformSkillOperationId } from '../src/types.ts'
import type { InsightCustomSkillId, InsightCustomSkillSnapshot } from '../src/shared/skill-inventory.ts'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import * as plugin from '../src/client/index.ts'
import { apply as resourcesApply, inject as resourcesInject } from '@deepseek-ai/dsh-client-resources/src/client/index.ts'
import { CATALOG_FIXTURE, CATEGORY_FIXTURE, catalogResponse, catalogTransport } from './fixtures/catalog.ts'
import { SkillInstallProgressModal } from '../src/client/SkillInstallProgressModal.tsx'
import { zh } from '../src/client/locales.ts'
import { skillCatalogAddress } from '../src/client/skill-catalog-resource.ts'

/** Extract the URL from a fetch request input. */
function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

usePinnedBrowserLanguages('zh-CN')
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function installed(skills: readonly { id: string; version: string }[] = []) {
  return { skills: skills as never }
}

function platformRemote(snapshot = installed()) {
  return RemoteMock.create()
    .unary('insightPlatformSkills/listInstalled', ok(snapshot))
    .unary('insightPlatformSkills/removeSkill', ok(snapshot))
    .unary('insightPlatformSkills/cancel', ok({ kind: 'cancelled', operationId: 'operation' } as never))
    .stream('insightPlatformSkills/installSkill', openStream())
}

function inventoryRemote() {
  return {
    list: vi.fn(async () => ok({ complete: true, entries: [] })),
    listCustom: vi.fn(async () => ok<InsightCustomSkillSnapshot>({ complete: true, entries: [] })),
    removeCustom: vi.fn(async () => ok(undefined)),
  }
}

async function mountMarket(
  fetchImplementation = vi.fn(catalogTransport(CATALOG_FIXTURE)), settle = true,
  platform = platformRemote(),
  inventory = inventoryRemote(),
  expectedCardCount = 6,
  track = vi.fn(),
) {
  vi.stubGlobal('fetch', fetchImplementation)
  const runtime = await SlotTestRuntime.create()
  runtime.ctx.provide('insightAnalytics', { track } as never)
  runtime.ctx.provide('layout', { selectPanel: vi.fn() })
  vi.spyOn(runtime.remote, '$mount').mockImplementation(async () => {
    runtime.remote.provideNamespaces({
      insightPlatformSkills: platform.remote.insightPlatformSkills,
      insightSkills: inventory,
    })
    return async () => {}
  })
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.mount({ inject: [...resourcesInject], apply: resourcesApply })
  const feature = await runtime.mount(plugin)
  await runtime.root.declare({
    main: { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
    'conversation.input.left': { kind: 'list', scope: 'session' },
  }, ({ renderSlot }) => <>
    {renderSlot('sidebar.panellist', { size: 20, active: true })}
    {renderSlot('main', {}, { entryKey: 'insight-skill-center' })}
    {renderSlot('shell.overlay', {})}
  </>)
  const view = runtime.renderRoot()
  if (settle) await waitFor(() => { expect(view.queryAllByRole('article')).toHaveLength(expectedCardCount) })
  return { runtime, feature, view, locale, fetchImplementation, platform, inventory }
}

it('reports skill center and detail views through the registered analytics service', async () => {
  const track = vi.fn()
  const inventory = inventoryRemote()
  inventory.listCustom.mockResolvedValue(ok({ complete: true, entries: [{
    id: brandString<InsightCustomSkillId>('private-skill-id'), name: 'private-skill-name',
    description: 'Custom skill', origin: 'account', removable: true,
  }] }))
  const { view } = await mountMarket(undefined, true, undefined, inventory, 6, track)
  expect(track).toHaveBeenCalledExactlyOnceWith('page_view', {
    page_name: 'skill_center', surface: 'main_panel', entry: 'unknown',
  })
  const trigger = within(view.getAllByRole('article')[0]!).getByRole('button', { name: /查看详情$/u })
  fireEvent.click(trigger)
  expect(track).toHaveBeenLastCalledWith('page_view', {
    page_name: 'skill_detail', surface: 'dialog', entry: 'skill_center', source: 'official', target_id: 'influencer-integration',
  })
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.click(trigger)
  expect(track).toHaveBeenCalledTimes(3)
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.click(view.getByRole('tab', { name: '自定义技能' }))
  fireEvent.click(await view.findByRole('button', { name: 'private-skill-name，查看详情' }))
  expect(track).toHaveBeenLastCalledWith('page_view', {
    page_name: 'skill_detail', surface: 'dialog', entry: 'skill_center', source: 'account',
  })
  expect(JSON.stringify(track.mock.calls)).not.toContain('private-skill')
})

it('mounts the market below Plugins and removes the page, overlays, and navigation on unload', async () => {
  const { runtime, feature, view } = await mountMarket()
  expect(view.getByRole('heading', { name: /找到适合你的/ })).toBeTruthy()
  expect(view.getAllByRole('article')).toHaveLength(6)
  expect(view.queryByText('三步完成技能安装')).toBeNull()
  expect(view.queryByRole('button', { name: /切换到.*模式/ })).toBeNull()
  expect(runtime.slots.entries('sidebar.panellist')[0]?.options).toMatchObject({ id: 'insight-skill-center', order: 1 })
  expect(runtime.slots.entries('conversation.input.left')).toHaveLength(1)
  fireEvent.click(within(view.getAllByRole('article')[0]!).getByRole('button', { name: /查看详情$/u }))
  expect(view.getByRole('dialog')).toBeTruthy()
  await act(() => feature.dispose())
  for (const name of ['main', 'sidebar.panellist', 'shell.overlay', 'conversation.input.left'] as const) {
    expect(runtime.slots.entries(name)).toHaveLength(0)
  }
  expect(view.queryByRole('dialog')).toBeNull()
  expect(view.queryByRole('heading', { name: /找到适合你的/ })).toBeNull()
})

it('filters the fetched catalog while typing, submits immediately, and restores all cards when cleared', async () => {
  const { view } = await mountMarket()
  const input = view.getByRole('searchbox')
  const firstCard = view.getAllByRole('article')[0]!
  const name = within(firstCard).getByRole('heading').textContent
  fireEvent.change(input, { target: { value: name } })
  await waitFor(() =>{  expect(view.getAllByRole('article')).toHaveLength(1) })
  fireEvent.change(input, { target: { value: 'NO-SUCH-DEMO-SKILL' } })
  fireEvent.submit(view.getByRole('search'))
  expect(view.queryAllByRole('article')).toHaveLength(0)
  expect(view.getByText(/没有找到/)).toBeTruthy()
  fireEvent.change(input, { target: { value: '' } })
  fireEvent.submit(view.getByRole('search'))
  expect(view.getAllByRole('article')).toHaveLength(6)
})

it('opens complete details and restores the invoking control after Escape', async () => {
  const { view } = await mountMarket()
  const first = view.getAllByRole('article')[0]!
  const name = within(first).getByRole('heading').textContent
  const trigger = within(first).getByRole('button', { name: /查看详情$/u })
  trigger.focus()
  fireEvent.click(trigger)
  const dialog = view.getByRole('dialog', { name })
  expect(within(dialog).getByText('v1.2.0')).toBeTruthy()
  expect(within(dialog).getByRole('region', { name: '描述' })).toBeTruthy()
  for (const paragraph of CATALOG_FIXTURE.skills[0]!.description.split('\n')) {
    expect(within(dialog).getByText(paragraph)).toBeTruthy()
  }
  expect(within(dialog).getByRole('button', { name: '安装' })).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(view.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

it('reads the latest catalog on every page entry while preset initialization retains its catalog', async () => {
  const catalog = { skills: [...CATALOG_FIXTURE.skills] }
  const { runtime, view, fetchImplementation } = await mountMarket(vi.fn(catalogTransport(catalog)))
  const presets = new AbortController()
  onTestFinished(() => { presets.abort() })
  // The shell's preset bootstrap holds its subscription while the main page is closed.
  act(() => { runtime.ctx.resources.pin(skillCatalogAddress(0, 'presets'), presets.signal) })
  const catalogCalls = () => fetchImplementation.mock.calls.filter(([url]) => requestUrl(url).includes('/skills?')).length
  await waitFor(() => { expect(catalogCalls()).toBe(2) })
  view.unmount()
  for (const [index, name] of ['最新技能', '再次更新的技能'].entries()) {
    catalog.skills[0] = { ...CATALOG_FIXTURE.skills[0]!, name }
    const reopened = runtime.renderRoot()
    await reopened.findByRole('heading', { name })
    expect(catalogCalls()).toBe(index + 3)
    reopened.unmount()
  }
})

it('shows discovered custom skills during a partial read and retries on request', async () => {
  const inventory = inventoryRemote()
  const entry = {
    id: brandString<InsightCustomSkillId>('account-brief'), name: 'account-brief', description: '账号技能', origin: 'account' as const, removable: true,
  }
  inventory.listCustom.mockResolvedValueOnce(ok({ complete: false, entries: [entry] }))
    .mockResolvedValueOnce(ok({ complete: true, entries: [entry] }))
  const { view } = await mountMarket(undefined, true, undefined, inventory)
  expect(inventory.listCustom).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('tab', { name: '自定义技能' }))
  const panel = within(view.getByRole('tabpanel', { name: '自定义技能' }))
  const retry = await panel.findByRole('button', { name: '重试' })
  expect(panel.getByRole('heading', { name: 'account-brief' })).toBeTruthy()
  fireEvent.click(retry)
  await view.findByText('共 1 个技能')
  expect(panel.queryByRole('button', { name: '重试' })).toBeNull()
})

it('shows install controls without exposing the former download or prompt-copy actions', async () => {
  const { view } = await mountMarket()
  expect(within(view.getAllByRole('article')[0]!).getByRole('button', { name: '安装' })).toBeTruthy()
  expect(view.queryByRole('button', { name: /复制安装指令|下载 ZIP/ })).toBeNull()
  expect(view.getAllByRole('article')).toHaveLength(6)
})

it('keeps the custom removal failure visible and refreshes the list after the failed request', async () => {
  const inventory = inventoryRemote()
  const entry = {
    id: brandString<InsightCustomSkillId>('account-brief'), name: 'account-brief', description: '账号技能', origin: 'account' as const, removable: true,
  }
  inventory.listCustom.mockResolvedValue(ok({ complete: true, entries: [entry] }))
  inventory.removeCustom.mockRejectedValueOnce(new Error('Could not remove one file'))
  const { view } = await mountMarket(undefined, true, undefined, inventory)
  fireEvent.click(view.getByRole('tab', { name: '自定义技能' }))
  fireEvent.click(await view.findByRole('button', { name: 'account-brief，查看详情' }))
  fireEvent.click(within(view.getByRole('dialog', { name: 'account-brief' })).getByRole('button', { name: '删除技能' }))
  const confirmation = within(view.getByRole('dialog', { name: '删除技能' }))
  expect(inventory.removeCustom).not.toHaveBeenCalled()
  fireEvent.click(confirmation.getByRole('button', { name: '删除技能' }))
  expect((await confirmation.findByRole('alert')).textContent).toBe(zh.deleteCustomFailed)
  await waitFor(() => { expect(inventory.listCustom).toHaveBeenCalledTimes(2) })
})

it('keeps the install operation modal blocking while cancellation settles', () => {
  const cancel = vi.fn()
  const operationId = brandString<PlatformSkillOperationId>('operation')
  const view = render(<SkillInstallProgressModal updating={false} cancelling cancellable
    progress={{ kind: 'progress', operationId, phase: 'download', receivedBytes: 2, totalBytes: 4 }}
    t={key => zh[key]} onCancel={cancel} />)
  expect(view.getByRole('dialog', { name: '正在安装' })).toBeTruthy()
  expect(view.getByText('正在取消，等待操作结束')).toBeTruthy()
  expect(view.getByRole('button', { name: '取消' }).getAttribute('disabled')).not.toBeNull()
  expect(view.getByRole('progressbar').getAttribute('value')).toBe('2')
  expect(cancel).not.toHaveBeenCalled()
})

it.each([null, 14])('retains one progress dialog and final toast through sixteen presets with failure %s', async (failedId) => {
  const skills = Array.from({ length: 16 }, (_, index) => ({
    ...CATALOG_FIXTURE.skills[0]!, id: index + 1, skillId: `preset-skill-${index + 1}`, name: `预置技能 ${index + 1}`,
  }))
  vi.stubGlobal('__INSIGHT_SKILL_CENTER_CONFIG__', { presetSkillIds: skills.map(skill => skill.skillId) })
  let completed = 0
  let snapshot = installed()
  const platform = RemoteMock.create()
    .unary('insightPlatformSkills/claimPresetInstallation', ok(true))
    .unary('insightPlatformSkills/listPendingPresets', () => ok(skills.filter(skill =>
      skill.id > completed || skill.id === failedId).map(skill => ({
      id: brandString<InsightSkillId>(skill.skillId),
    }))))
    .unary('insightPlatformSkills/listInstalled', () => ok(snapshot))
    .unary('insightPlatformSkills/waitForInstallation', () => ok(snapshot))
    .unary('insightPlatformSkills/removeSkill', ok(snapshot))
    .unary('insightPlatformSkills/cancel', ok({ kind: 'cancelled', operationId: 'unused' } as never))
    .stream('insightPlatformSkills/installSkill', openStream())
  const { view } = await mountMarket(vi.fn(catalogTransport({ skills })), true, platform, undefined, 16)
  const dialog = await view.findByRole('dialog', { name: '正在安装预置技能' })
  for (let index = 0; index < skills.length; index++) {
    await platform.streams.opened('insightPlatformSkills/installSkill', index + 1)
    expect(view.getByRole('dialog', { name: '正在安装预置技能' })).toBe(dialog)
    expect(view.queryByRole('alert')).toBeNull()
    const request = platform.remote.insightPlatformSkills.installSkill.mock.calls[index]?.[0]
    if (request === undefined) throw new Error('Missing preset install request')
    completed++
    snapshot = installed(skills.slice(0, completed).filter(skill => skill.id !== failedId).map(skill => ({
      id: skill.skillId, version: skill.packageVersion,
    })))
    if (completed === failedId) {
      platform.streams.fail('insightPlatformSkills/installSkill', new Error('invalid package'))
      continue
    }
    platform.streams.push('insightPlatformSkills/installSkill', {
      kind: 'complete', operationId: request.operationId,
      skill: { id: request.id, version: request.version },
    })
    platform.streams.end('insightPlatformSkills/installSkill')
  }
  await waitFor(() => { expect(view.queryByRole('dialog', { name: '正在安装预置技能' })).toBeNull() })
  expect(view.getByRole('alert').textContent).toContain(failedId === null ? '预置技能安装完成' : '预置技能安装未完成')
  expect(view.getAllByText('已安装', { exact: true })).toHaveLength(failedId === null ? 16 : 15)
})

it('waits for Host admission before cancelling, then closes only after a cancelled terminal frame', async () => {
  const platform = platformRemote()
  const { view } = await mountMarket(undefined, true, platform)
  const card = view.getAllByRole('article')[0]!
  fireEvent.click(within(card).getByRole('button', { name: '安装' }))
  await platform.streams.opened('insightPlatformSkills/installSkill', 1)
  const cancel = view.getByRole('button', { name: '取消' })
  expect(cancel.getAttribute('disabled')).not.toBeNull()
  const request = platform.remote.insightPlatformSkills.installSkill.mock.calls[0]?.[0] as { operationId: string } | undefined
  if (request === undefined) throw new Error('platform install request missing')
  platform.streams.push('insightPlatformSkills/installSkill', { kind: 'progress', operationId: request.operationId, phase: 'validate' })
  await waitFor(() => { expect(view.getByRole('button', { name: '取消' }).getAttribute('disabled')).toBeNull() })
  fireEvent.click(view.getByRole('button', { name: '取消' }))
  expect(view.getByText('正在取消，等待操作结束')).toBeTruthy()
  platform.streams.push('insightPlatformSkills/installSkill', { kind: 'cancelled', operationId: request.operationId })
  platform.streams.end('insightPlatformSkills/installSkill')
  await waitFor(() => { expect(view.queryByRole('dialog', { name: '正在安装' })).toBeNull() })
})

it('treats a late cancel that reaches a committed terminal frame as an installed skill', async () => {
  let snapshot = installed()
  const platform = RemoteMock.create()
    .unary('insightPlatformSkills/listInstalled', () => ok(snapshot))
    .unary('insightPlatformSkills/removeSkill', ok(snapshot))
    .unary('insightPlatformSkills/cancel', () => ok({ kind: 'complete', operationId: 'operation', skill: { id: 'influencer-integration', version: '1.2.0' } } as never))
    .stream('insightPlatformSkills/installSkill', openStream())
  const { view } = await mountMarket(undefined, true, platform)
  fireEvent.click(within(view.getAllByRole('article')[0]!).getByRole('button', { name: '安装' }))
  await platform.streams.opened('insightPlatformSkills/installSkill', 1)
  const request = platform.remote.insightPlatformSkills.installSkill.mock.calls[0]?.[0] as { operationId: string } | undefined
  if (request === undefined) throw new Error('platform install request missing')
  platform.streams.push('insightPlatformSkills/installSkill', { kind: 'progress', operationId: request.operationId, phase: 'commit' })
  await waitFor(() => { expect(view.getByRole('button', { name: '取消' }).getAttribute('disabled')).toBeNull() })
  fireEvent.click(view.getByRole('button', { name: '取消' }))
  snapshot = installed([{ id: 'influencer-integration', version: '1.2.0' }])
  platform.streams.push('insightPlatformSkills/installSkill', { kind: 'complete', operationId: request.operationId, skill: { id: 'influencer-integration', version: '1.2.0' } })
  platform.streams.end('insightPlatformSkills/installSkill')
  await waitFor(() => { expect(within(view.getAllByRole('article')[0]!).getByText('已安装', { exact: true })).toBeTruthy() })
})

it('keeps completed installation feedback when a late cancel request rejects', async () => {
  let snapshot = installed()
  const cancellation = Promise.withResolvers<never>()
  const platform = RemoteMock.create()
    .unary('insightPlatformSkills/listInstalled', () => ok(snapshot))
    .unary('insightPlatformSkills/removeSkill', ok(snapshot))
    .unary('insightPlatformSkills/cancel', () => cancellation.promise)
    .stream('insightPlatformSkills/installSkill', openStream())
  const { view } = await mountMarket(undefined, true, platform)
  fireEvent.click(within(view.getAllByRole('article')[0]!).getByRole('button', { name: '安装' }))
  await platform.streams.opened('insightPlatformSkills/installSkill', 1)
  const request = platform.remote.insightPlatformSkills.installSkill.mock.calls[0]?.[0] as { operationId: string } | undefined
  if (request === undefined) throw new Error('platform install request missing')
  platform.streams.push('insightPlatformSkills/installSkill', { kind: 'progress', operationId: request.operationId, phase: 'commit' })
  await waitFor(() => { expect(view.getByRole('button', { name: '取消' }).getAttribute('disabled')).toBeNull() })
  fireEvent.click(view.getByRole('button', { name: '取消' }))
  await waitFor(() => { expect(platform.remote.insightPlatformSkills.cancel.mock.calls).toHaveLength(1) })
  snapshot = installed([{ id: 'influencer-integration', version: '1.2.0' }])
  platform.streams.push('insightPlatformSkills/installSkill', { kind: 'complete', operationId: request.operationId, skill: { id: 'influencer-integration', version: '1.2.0' } })
  platform.streams.end('insightPlatformSkills/installSkill')
  await waitFor(() => { expect(view.getByRole('alert').textContent).toContain('技能已安装') })
  await act(async () => { cancellation.reject(new Error('operation already settled')) })
  await waitFor(() => { expect(view.getByRole('alert').textContent).toContain('技能已安装') })
})

it('removes an installed skill by its technical name after confirmation', async () => {
  let snapshot = installed([{ id: 'influencer-integration', version: '0.0.1' }])
  const platform = RemoteMock.create()
    .unary('insightPlatformSkills/listInstalled', () => ok(snapshot))
    .unary('insightPlatformSkills/removeSkill', () => { snapshot = installed(); return ok(snapshot) })
    .unary('insightPlatformSkills/cancel', ok({ kind: 'cancelled', operationId: 'operation' } as never))
    .stream('insightPlatformSkills/installSkill', openStream())
  const { view } = await mountMarket(undefined, true, platform)
  const card = view.getAllByRole('article')[0]!
  expect(within(card).getByRole('button', { name: '更新' })).toBeTruthy()
  fireEvent.click(within(card).getByRole('button', { name: /查看详情$/u }))
  const dialog = view.getByRole('dialog')
  expect(within(dialog).getByRole('button', { name: '更新' })).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: '移除' }))
  const confirmation = within(view.getByRole('dialog', { name: '移除技能' }))
  expect(platform.remote.insightPlatformSkills.removeSkill).not.toHaveBeenCalled()
  fireEvent.click(confirmation.getByRole('button', { name: '移除' }))
  expect(platform.remote.insightPlatformSkills.removeSkill).toHaveBeenCalledWith({ id: 'influencer-integration' }, undefined)
  await waitFor(() => { expect(within(view.getAllByRole('article')[0]!).getByRole('button', { name: '安装' })).toBeTruthy() })
})

it('treats a technical-name rename as a new skill', async () => {
  const catalogue = { skills: [{ ...CATALOG_FIXTURE.skills[0], skillId: 'renamed-integration' }] }
  const platform = platformRemote(installed([{ id: 'influencer-integration', version: '1.2.0' }]))
  const { view } = await mountMarket(vi.fn(catalogTransport(catalogue)), true, platform, undefined, 2)
  expect(within(view.getAllByRole('article')[0]!).getByRole('button', { name: '安装' })).toBeTruthy()
})

it.each([undefined, 'changed-id', 'duplicated-id', {}, 1])('ignores external API id %j for installation matching', async (id) => {
  const catalogue = { skills: [{ ...CATALOG_FIXTURE.skills[0], id }] }
  const platform = platformRemote(installed([{ id: 'influencer-integration', version: '1.2.0' }]))
  const { view } = await mountMarket(vi.fn(catalogTransport(catalogue)), true, platform, undefined, 1)
  expect(within(view.getByRole('article')).getByText('已安装', { exact: true })).toBeTruthy()
})

it('accepts duplicate external API ids when technical names are distinct', async () => {
  const catalogue = { skills: [
    { ...CATALOG_FIXTURE.skills[0], id: 'duplicated-id' },
    { ...CATALOG_FIXTURE.skills[1], id: 'duplicated-id' },
  ] }
  const { view } = await mountMarket(vi.fn(catalogTransport(catalogue)), true, undefined, undefined, 2)
  expect(view.getAllByRole('article')).toHaveLength(2)
})

it('keeps an installed skill missing from the catalogue removable', async () => {
  let snapshot = installed([{ id: 'retired-platform-skill', version: '1.0.0' }])
  const platform = RemoteMock.create()
    .unary('insightPlatformSkills/listInstalled', () => ok(snapshot))
    .unary('insightPlatformSkills/removeSkill', () => { snapshot = installed(); return ok(snapshot) })
    .unary('insightPlatformSkills/cancel', ok({ kind: 'cancelled', operationId: 'operation' } as never))
    .stream('insightPlatformSkills/installSkill', openStream())
  const { view } = await mountMarket(undefined, true, platform, undefined, 7)
  const card = view.getByRole('heading', { name: 'retired-platform-skill' }).closest('article')
  if (card === null) throw new Error('retired platform skill card missing')
  expect(within(card).getByText('该已安装技能已不在技能目录中，你仍可将其移除')).toBeTruthy()
  fireEvent.click(within(card).getByRole('button', { name: /查看详情$/u }))
  fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: '移除' }))
  fireEvent.click(within(view.getByRole('dialog', { name: '移除技能' })).getByRole('button', { name: '移除' }))
  await waitFor(() => { expect(view.queryByRole('heading', { name: 'retired-platform-skill' })).toBeNull() })
})

it('keeps installed skills removable while the catalogue is unavailable', async () => {
  let snapshot = installed([{ id: 'retired-platform-skill', version: '1.0.0' }])
  const platform = RemoteMock.create()
    .unary('insightPlatformSkills/listInstalled', () => ok(snapshot))
    .unary('insightPlatformSkills/removeSkill', () => { snapshot = installed(); return ok(snapshot) })
    .unary('insightPlatformSkills/cancel', ok({ kind: 'cancelled', operationId: 'operation' } as never))
    .stream('insightPlatformSkills/installSkill', openStream())
  const fetchImplementation = vi.fn<typeof fetch>((input, init) => requestUrl(input).includes('/skill-categories?')
    ? catalogTransport(CATALOG_FIXTURE)(input, init) : Promise.resolve(new Response('', { status: 503 })))
  const { view } = await mountMarket(fetchImplementation, false, platform)
  await view.findByRole('button', { name: '重试' })
  const card = view.getByRole('heading', { name: 'retired-platform-skill' }).closest('article')
  if (card === null) throw new Error('retired platform skill card missing')
  fireEvent.click(within(card).getByRole('button', { name: /查看详情$/u }))
  fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: '移除' }))
  fireEvent.click(within(view.getByRole('dialog', { name: '移除技能' })).getByRole('button', { name: '移除' }))
  await waitFor(() => { expect(view.queryByRole('heading', { name: 'retired-platform-skill' })).toBeNull() })
})

it('localizes page controls while preserving catalog text from the API', async () => {
  const { view, locale } = await mountMarket()
  const input = view.getByRole('searchbox')
  fireEvent.change(input, { target: { value: 'workflow' } })
  fireEvent.submit(view.getByRole('search'))
  expect(view.getAllByRole('article')).toHaveLength(1)
  act(() => { locale.setLocale('en') })
  expect(view.getByRole('heading', { name: /Find the right/ })).toBeTruthy()
  expect(view.getByRole('button', { name: /View details$/u })).toBeTruthy()
  expect(view.getByRole('button', { name: 'Install' })).toBeTruthy()
  expect(view.getByRole('searchbox')).toBe(input)
  expect(view.getByRole('heading', { name: '创意工作流搭建与评估' })).toBeTruthy()
  fireEvent.change(input, { target: { value: '达人整合' } })
  fireEvent.submit(view.getByRole('search'))
  expect(view.getAllByRole('article')).toHaveLength(1)
})

it('shows a loading state, reports request failure, and retries only after the user requests it', async () => {
  const pending = Promise.withResolvers<Response>()
  let firstCatalog = true
  const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
    if (requestUrl(input).includes('/skills?') && firstCatalog) { firstCatalog = false; return pending.promise }
    return catalogTransport(CATALOG_FIXTURE)(input, init)
  })
  const { view } = await mountMarket(fetchImplementation, false)
  expect(view.queryAllByRole('article')).toHaveLength(0)
  expect(view.getByRole('status')).toBeTruthy()
  await act(async () => { pending.resolve(new Response('', { status: 503 })) })
  await view.findByRole('button', { name: '重试' })
  expect(fetchImplementation.mock.calls.filter(([url]) => requestUrl(url).includes('/skills?'))).toHaveLength(1)
  fireEvent.click(view.getByRole('button', { name: '重试' }))
  await waitFor(() => { expect(view.getAllByRole('article')).toHaveLength(6) })
  expect(fetchImplementation.mock.calls.filter(([url]) => typeof url === 'string' && url.includes('/skills?'))).toHaveLength(2)
})

it('distinguishes an empty published catalog from unmatched search results', async () => {
  const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(Response.json(catalogResponse({ skills: [] })))
  const { view } = await mountMarket(fetchImplementation, false)
  await view.findByText('暂时还没有已上架技能')
  expect(view.queryByText(/没有找到/)).toBeNull()
})

it('aborts the catalog request and removes its provider when the plugin unloads', async () => {
  const pending = Promise.withResolvers<Response>()
  const fetchImplementation = vi.fn<typeof fetch>((input, init) => requestUrl(input).includes('/skill-categories?')
    ? catalogTransport(CATALOG_FIXTURE)(input, init) : pending.promise)
  const { runtime, feature, view } = await mountMarket(fetchImplementation, false)
  await waitFor(() => { expect(fetchImplementation.mock.calls.some(([url]) => requestUrl(url).includes('/skills?'))).toBe(true) })
  const signal = fetchImplementation.mock.calls.find(([url]) => requestUrl(url).includes('/skills?'))?.[1]?.signal
  expect(signal?.aborted).toBe(false)
  await act(() => feature.dispose())
  expect(signal?.aborted).toBe(true)
  await act(async () => { pending.resolve(Response.json(catalogResponse(CATALOG_FIXTURE))) })
  expect(view.queryAllByRole('article')).toHaveLength(0)
  expect(runtime.slots.entries('main')).toHaveLength(0)
})

it('filters official skills by configured category and search, retaining multiple scene memberships', async () => {
  const platform = platformRemote(installed([{ id: 'retired-platform-skill', version: '1.0.0' }]))
  const { view, locale } = await mountMarket(undefined, true, platform, undefined, 7)
  const group = await view.findByRole('group', { name: '技能分类' })
  await waitFor(() => { expect(within(group).getAllByRole('button')).toHaveLength(10) })
  expect(within(group).getAllByRole('button').map(button => button.textContent)).toEqual([
    '全部', ...CATEGORY_FIXTURE.map(category => category.name),
  ])
  expect(within(group).getByRole('button', { name: '全部' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(within(group).getByRole('button', { name: '策略' }))
  expect(view.getByText('共 2 个技能')).toBeTruthy()
  expect(view.getByRole('heading', { name: '达人整合' })).toBeTruthy()
  expect(view.queryByRole('heading', { name: 'retired-platform-skill' })).toBeNull()
  const search = view.getByRole('searchbox')
  fireEvent.change(search, { target: { value: '达人' } })
  fireEvent.submit(view.getByRole('search'))
  expect(view.getByText('共 1 个技能')).toBeTruthy()
  fireEvent.click(within(group).getByRole('button', { name: '达人' }))
  expect(view.getByRole('heading', { name: '达人整合' })).toBeTruthy()
  expect((search as HTMLInputElement).value).toBe('达人')
  fireEvent.change(search, { target: { value: '' } })
  fireEvent.submit(view.getByRole('search'))
  fireEvent.click(within(group).getByRole('button', { name: '办公' }))
  expect(view.getByText('该分类下暂时没有技能')).toBeTruthy()
  fireEvent.click(within(group).getByRole('button', { name: '全部' }))
  expect(view.getByRole('heading', { name: 'retired-platform-skill' })).toBeTruthy()
  act(() => { locale.setLocale('en') })
  expect(view.getByRole('group', { name: 'Skill categories' })).toBeTruthy()
  expect(within(group).getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true')
  expect(within(group).getByRole('button', { name: '策略' })).toBeTruthy()
  fireEvent.click(view.getByRole('tab', { name: 'Custom skills' }))
  expect(view.queryByRole('group', { name: 'Skill categories' })).toBeNull()
})

it('keeps all skills usable and retries a failed category read', async () => {
  let failed = false
  const transport = catalogTransport(CATALOG_FIXTURE)
  const fetchImplementation = vi.fn<typeof fetch>((input, init) => {
    if (requestUrl(input).includes('/skill-categories?') && !failed) {
      failed = true
      return Promise.resolve(new Response('', { status: 503 }))
    }
    return transport(input, init)
  })
  const { view } = await mountMarket(fetchImplementation)
  const notice = await view.findByText('暂时无法加载分类，可浏览全部技能或重试')
  expect(view.getAllByRole('article')).toHaveLength(6)
  const container = notice.closest('[role="status"]')
  if (container === null) throw new Error('Category failure notice missing')
  fireEvent.click(within(container as HTMLElement).getByRole('button', { name: '重试' }))
  await view.findByRole('button', { name: '策略' })
  expect(view.queryByText('暂时无法加载分类，可浏览全部技能或重试')).toBeNull()
})

it('respects source filters and shows only one local All option', async () => {
  const transport = catalogTransport(CATALOG_FIXTURE)
  const categories = [
    { id: 20, businessChannel: 'A', code: 'ALL', name: '全部', filters: {}, sort: 0 },
    { id: 21, businessChannel: 'A', code: 'CREATOR', name: '创作者', filters: { source: 'CREATOR' }, sort: 10 },
  ]
  const fetchImplementation = vi.fn<typeof fetch>((input, init) => requestUrl(input).includes('/skill-categories?')
    ? Promise.resolve(Response.json({ code: 'SUCCESS', data: { records: categories } })) : transport(input, init))
  const { view } = await mountMarket(fetchImplementation)
  const group = await view.findByRole('group', { name: '技能分类' })
  const creator = await within(group).findByRole('button', { name: '创作者' })
  expect(within(group).getAllByRole('button', { name: '全部' })).toHaveLength(1)
  fireEvent.click(creator)
  expect(view.queryAllByRole('article')).toHaveLength(0)
  expect(view.getByText('该分类下暂时没有技能')).toBeTruthy()
})
