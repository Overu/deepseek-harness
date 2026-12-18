// @vitest-environment jsdom
/** Product title registration preserves languages and releases the official fallback on teardown. */
import { act } from '@testing-library/react'
import { describe, expect, it, onTestFinished } from 'vitest'
import { SlotTestRuntime, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { HeroShell } from '../../../client/ui-conversation/src/client/skeleton/EmptyHero.tsx'
import { en } from '../../../client/ui-conversation/src/client/locales.ts'
import { apply, inject } from '../src/client/index.ts'
import { heroDictionaries } from '../src/client/locales.ts'

function HeroProbe({ renderSlot }: PropsRenderSlots<'conversation.hero.headline' | 'conversation.hero.brand.mark'>) {
  return <HeroShell t={makeTranslate(en)} renderSlot={renderSlot as never} />
}

describe('Insight welcome ownership', () => {
  it('retains every supported locale title without a badge and restores the default after disposal', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const locale = new LocaleRuntime(runtime.ctx)
    for (const id of Object.keys(heroDictionaries)) {
      if (id !== 'zh' && id !== 'en') locale.addLanguage({ id, label: id, fallback: 'en' })
    }
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    await runtime.root.declare({
      'conversation.hero.brand.mark': { kind: 'single', scope: 'root' },
      'conversation.hero.headline': { kind: 'single', scope: 'root', inline: true },
    }, HeroProbe)
    const product = await runtime.mount({ inject: [...inject], apply })
    const view = runtime.renderRoot()
    for (const [id, dictionary] of Object.entries(heroDictionaries)) {
      await act(async () => { locale.setLocale(id) })
      expect(view.getByText(dictionary.headline)).toBeTruthy()
      expect(view.queryByText('Preview')).toBeNull()
      expect(view.queryByText('预览版')).toBeNull()
    }
    await product.dispose()
    expect(runtime.slots.entries('conversation.hero.headline')).toHaveLength(0)
    expect(view.getByText('Into the Unknown')).toBeTruthy()
    expect(view.getByText('Preview')).toBeTruthy()
  })
})
