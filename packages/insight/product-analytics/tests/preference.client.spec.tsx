// @vitest-environment jsdom
/** Preference interaction follows accepted Host values and reports failures. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { ComponentProps } from 'react'
import { AnalyticsPreference } from '../src/client/preference.ts'
import { PreferenceRow } from '../src/client/PreferenceRow.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

function fixture(dictionary: typeof en = en) {
  const read = vi.fn(async () => ({ ok: true as const, value: true as boolean | null }))
  const write = vi.fn(async (enabled: boolean) => ({ ok: true as const, value: enabled as boolean | null }))
  const preference = new AnalyticsPreference(read, write)
  const props = {
    usePreference: bindSnapshotSelector(preference.state),
    setEnabled: (enabled: boolean) => preference.setEnabled(enabled),
    refresh: () => preference.refresh(), t: (key: keyof typeof en) => dictionary[key],
  } as ComponentProps<typeof PreferenceRow>
  return { read, write, preference, props }
}

it('shows the accepted value and disables the switch until the save completes', async () => {
  const { preference, props, write } = fixture()
  const pending = Promise.withResolvers<{ ok: true; value: boolean | null }>()
  write.mockReturnValueOnce(pending.promise)
  render(<PreferenceRow {...props} />)
  expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true)
  await preference.refresh()
  await waitFor(() => { expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true') })
  fireEvent.click(screen.getByRole('switch'))
  expect(write).toHaveBeenCalledExactlyOnceWith(false)
  await waitFor(() => { expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true) })
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true')
  pending.resolve({ ok: true, value: false })
  await waitFor(() => { expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false') })
})

it('reports an unknown save outcome and reloads the accepted value on retry', async () => {
  const { preference, props, read, write } = fixture()
  write.mockResolvedValueOnce({ ok: true, value: null })
  render(<PreferenceRow {...props} />)
  await preference.refresh()
  await waitFor(() => { expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(false) })
  fireEvent.click(screen.getByRole('switch'))
  expect((await screen.findByRole('alert')).textContent).toContain(en.saveFailed)
  expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true)
  read.mockResolvedValueOnce({ ok: true, value: false })
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  await waitFor(() => { expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false') })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('displays the Chinese disclosure and retries a failed initial read', async () => {
  const { preference, props, read } = fixture(zh)
  read.mockRejectedValueOnce(new Error('offline'))
  render(<PreferenceRow {...props} />)
  await preference.refresh()
  expect(await screen.findByRole('switch', { name: zh.title })).toBeTruthy()
  expect(screen.getByText(zh.description)).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain(zh.loadFailed)
  fireEvent.click(screen.getByRole('button', { name: zh.retry }))
  await waitFor(() => { expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(false) })
})

it('ignores an old read after a newer read or disposal', async () => {
  const { preference, read } = fixture()
  const pending = Promise.withResolvers<{ ok: true; value: boolean | null }>()
  read.mockReturnValueOnce(pending.promise)
  const first = preference.refresh()
  read.mockResolvedValueOnce({ ok: true, value: false })
  await preference.refresh()
  pending.resolve({ ok: true, value: true })
  await first
  expect(preference.state.getSnapshot().enabled).toBe(false)
  preference.dispose()
  await preference.setEnabled(true)
  expect(preference.state.getSnapshot().enabled).toBe(false)
})
