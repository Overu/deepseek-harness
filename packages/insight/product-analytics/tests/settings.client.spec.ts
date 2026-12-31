/** The settings contribution follows the slot and plugin lifetime. */
import { Context, Service } from '@deepseek-ai/cordis'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { expect, it, vi } from 'vitest'
import { registerAnalyticsSettings } from '../src/client/settings.ts'
import type { PreferenceInjected } from '../src/client/PreferenceRow.tsx'

it('registers the account preference in data management and removes it on disposal', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SlotRegistry).await()
    ctx.provide('locale', new LocaleRuntime(ctx))
    const read = vi.fn(async () => ({ ok: true as const, value: true }))
    const write = vi.fn(async (value: boolean) => ({ ok: true as const, value }))
    const unsubscribe = vi.fn()
    let notify: ((available: boolean) => void) | undefined
    class FakeRemote extends Service { constructor(child: Context) { super(child, 'remote') } }
    await ctx.plugin(FakeRemote)
    ctx.provide('remote.insightAnalytics', { getPreference: read, setPreference: write } as never)
    ctx.provide('insightAnalytics', { onPolicyFrame: (listener: (available: boolean) => void) => { notify = listener; return unsubscribe } } as never)
    const slots = ctx.slots
    slots.register({ name: 'root', children: {
      'settings.general.group.data.item': { kind: 'list', scope: 'root' },
    } } as never, () => null)
    const fiber = ctx.inject(['slots', 'locale', 'insightAnalytics', 'remote', 'remote.insightAnalytics'], registerAnalyticsSettings)
    await fiber.await()
    await vi.waitFor(() => { expect(slots.entries('settings.general.group.data.item')).toHaveLength(1) })
    const row = slots.entries('settings.general.group.data.item')[0]!
    expect(row.options.id).toBe('insight-analytics-preference')
    const face = row.inject!() as PreferenceInjected & Record<string, unknown>
    await vi.waitFor(() => { expect(face.hooks.preference.getSnapshot().status).toBe('ready') })
    expect(face.hooks.preference.getSnapshot().enabled).toBe(true)
    await face.setEnabled(false)
    expect(write).toHaveBeenCalledExactlyOnceWith(false)
    expect(face.hooks.preference.getSnapshot().enabled).toBe(false)
    notify?.(false)
    expect(face.hooks.preference.getSnapshot().status).toBe('error')
    notify?.(true)
    await vi.waitFor(() => { expect(face.hooks.preference.getSnapshot().enabled).toBe(true) })
    await fiber.dispose()
    expect(slots.entries('settings.general.group.data.item')).toHaveLength(0)
    expect(unsubscribe).toHaveBeenCalledOnce()
  } finally {
    await ctx.fiber.dispose()
  }
})
