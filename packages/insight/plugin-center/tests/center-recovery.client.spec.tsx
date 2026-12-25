// @vitest-environment jsdom
/** Settings can recover a missing center independently of its renderer. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { CenterRecovery, watchCenterHealth } from '../src/client/index.ts'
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

it('resumes the active Host operation when another caller already started recovery', async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ protocolVersion: 1, phase: 'paused', canRetry: true }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ protocolVersion: 1, phase: 'installed', currentVersion: '1.3.2', message: '安装完成' }))
  vi.stubGlobal('fetch', request)
  const ui = render(<dl><CenterRecovery /></dl>)
  fireEvent.click(await ui.findByRole('button', { name: '手动重试' }))
  expect(await ui.findByText('v1.3.2 · 安装完成')).toBeTruthy()
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    centerUpdatePath + '/status', centerUpdatePath + '/retry', centerUpdatePath + '/status',
  ])
  expect(ui.queryByRole('button')).toBeNull()
})

it('aborts pending recovery when settings close and ignores a late conflict after reopening', async () => {
  const pending = Promise.withResolvers<Response>()
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ protocolVersion: 1, phase: 'paused', canRetry: true }))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({ protocolVersion: 1, phase: 'current', message: '已是最新版本' }))
  vi.stubGlobal('fetch', request)
  const ui = render(<dl><CenterRecovery /></dl>)
  fireEvent.click(await ui.findByRole('button', { name: '手动重试' }))
  const retrySignal = request.mock.calls[1]?.[1]?.signal
  expect(retrySignal?.aborted).toBe(false)
  ui.unmount()
  expect(retrySignal?.aborted).toBe(true)
  const reopened = render(<dl><CenterRecovery /></dl>)
  await reopened.findByText('已是最新版本')
  await act(async () => { pending.resolve(new Response(null, { status: 409 })) })
  expect(request).toHaveBeenCalledTimes(3)
  expect(reopened.getByRole('status').textContent).toBe('已是最新版本')
})

it('reports only settled center import failures or errors from the center tab and detaches on disposal', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}))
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
    expect(listeners.size).toBe(1)
    const failures = [{ id: 'dsh-insight-plugin-center' }]
    state.set({ syncing: true, failures })
    state.set({ syncing: false, failures: [{ id: 'some-other-plugin' }] })
    for (const report of listeners) report('plugins.tab', { options: { id: 'business' } })
    expect(request).not.toHaveBeenCalled()
    state.set({ syncing: false, failures })
    state.set({ syncing: true, failures: [] })
    state.set({ syncing: false, failures })
    expect(request).toHaveBeenCalledOnce()
    for (const report of listeners) report('plugins.tab', { options: { id: 'insight-enterprise' } })
    expect(request).toHaveBeenCalledTimes(2)
    expect(request).toHaveBeenLastCalledWith(centerUpdatePath + '/load-error', expect.objectContaining({ method: 'POST', body: '{}' }))
    await fiber.dispose()
    expect(request.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
    expect(listeners.size).toBe(0)
    state.set({ syncing: false, failures: [] })
    state.set({ syncing: false, failures })
    expect(request).toHaveBeenCalledTimes(2)
    const replacement = ctx.plugin({ inject: ['slots'], apply: watchCenterHealth })
    await replacement.await()
    expect(listeners.size).toBe(1)
    expect(request).toHaveBeenCalledTimes(3)
    state.set({ syncing: false, failures })
    expect(request).toHaveBeenCalledTimes(3)
    state.set({ syncing: false, failures: [] })
    state.set({ syncing: false, failures })
    expect(request).toHaveBeenCalledTimes(4)
    await replacement.dispose()
    expect(listeners.size).toBe(0)
  } finally {
    await ctx.fiber.dispose()
  }
})
