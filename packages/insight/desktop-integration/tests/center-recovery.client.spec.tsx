// @vitest-environment jsdom
/** Settings can recover a missing center independently of its renderer. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { CenterRecovery } from '../src/client/CenterRecovery.tsx'
import { watchCenterHealth } from '../src/client/center-health.ts'
import { centerUpdatePath } from '../src/shared/center-update.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('sends a single manual retry for a paused release and follows Host progress until restart', async () => {
  const pending = Promise.withResolvers<Response>()
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ protocolVersion: 1, phase: 'paused', canRetry: true, message: '自动修复已暂停' }))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({ protocolVersion: 1, phase: 'restart-required', message: '请重启因赛 AI' }))
  vi.stubGlobal('fetch', request)
  const ui = render(<dl><CenterRecovery /></dl>)
  fireEvent.click(await ui.findByText('手动重试'))
  expect(ui.queryByText('手动重试')).toBeNull()
  expect(request).toHaveBeenLastCalledWith(centerUpdatePath + '/retry', expect.objectContaining({
    method: 'POST', headers: { 'content-type': 'application/json', 'x-insight-center-update': '1' }, body: '{}',
  }))
  pending.resolve(Response.json({ protocolVersion: 1, phase: 'repairing', message: '正在修复' }))
  await ui.findByText('正在修复')
  await waitFor(() => { expect(ui.getByText('请重启因赛 AI')).toBeTruthy() }, { timeout: 3000 })
  expect(request).toHaveBeenCalledTimes(3)
  expect(ui.queryByRole('button')).toBeNull()
})

it('keeps recovery available when the local service is temporarily offline', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unavailable')))
  const ui = render(<dl><CenterRecovery /></dl>)
  expect(await ui.findByText('手动重试')).toBeTruthy()
  expect(ui.getByRole('status').textContent).toContain('暂时无法连接')
})

it('reports only settled center import failures or errors from the center tab and detaches on disposal', async () => {
  const request = vi.fn().mockResolvedValue(Response.json({}))
  vi.stubGlobal('fetch', request)
  const ctx = new Context()
  const state = createSnapshotStore<{ syncing: boolean; failures: { id: string }[] }>({ syncing: true, failures: [] })
  type Handler = (key: string, entry: { options: { id: string } }) => void
  const listeners = new Set<Handler>()
  ctx.provide('slots', {
    onEntryError(handler: Handler) {
      listeners.add(handler)
      return () => { listeners.delete(handler) }
    },
  })
  ctx.provide('modules', { entries: { state } })
  try {
    const fiber = ctx.plugin({ inject: ['slots'], apply: watchCenterHealth })
    await fiber.await()
    const failures = [{ id: 'dsh-insight-plugin-center' }]
    state.set({ syncing: true, failures })
    state.set({ syncing: false, failures: [{ id: 'some-other-plugin' }] })
    for (const report of listeners) report('plugins.tab', { options: { id: 'business' } })
    expect(request).not.toHaveBeenCalled()
    state.set({ syncing: false, failures })
    state.set({ syncing: false, failures })
    expect(request).toHaveBeenCalledOnce()
    for (const report of listeners) report('plugins.tab', { options: { id: 'insight-enterprise' } })
    expect(request).toHaveBeenCalledTimes(2)
    expect(request).toHaveBeenLastCalledWith(centerUpdatePath + '/load-error', expect.objectContaining({ method: 'POST', body: '{}' }))
    await fiber.dispose()
    expect(listeners.size).toBe(0)
    state.set({ syncing: false, failures: [] })
    state.set({ syncing: false, failures })
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    await ctx.fiber.dispose()
  }
})
