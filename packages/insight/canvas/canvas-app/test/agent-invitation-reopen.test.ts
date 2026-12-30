// @vitest-environment jsdom
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import type * as React from 'react'
import type * as ReactDom from 'react-dom/client'
const requireClient = createRequire(resolve(process.cwd(), '../src/client/CanvasTab.tsx'))
const { act, createElement, StrictMode } = requireClient('react') as typeof React
const { createRoot } = requireClient('react-dom/client') as typeof ReactDom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ tab: { contentId: 'dsh-resource://canvas/123', visible: true, navigation: { revision: 1, params: {} as object } }, frames: new Set<string>(), closed: vi.fn(), info: vi.fn(), subscribe: vi.fn() }))
vi.mock('@insight-ai/desktop-integration/client', () => ({ usePageView: vi.fn() }))
vi.mock('@deepseek-ai/dsh-util-crypto', () => ({ randomUUID: () => crypto.randomUUID() }))
vi.mock('../../src/client/canvas-view-navigation.ts', () => ({ createCanvasViewNavigation: () => ({ dispose() {}, navigate() {}, frameLoaded() {} }) }))
vi.mock('../../src/client/canvas-node-references.ts', () => ({ attachCanvasReferenceReceiver: () => ({ dispose() {}, hello() {} }) }))
import { CanvasTab } from '../../src/client/CanvasTab.tsx'

const failed = (contextId = 'old') => ({ canvasId: '123', contextId, readiness: { phase: 'failed', version: null, capabilities: { read: false, edit: false, run: false }, reason: { code: 'READ_REJECTED', message: 'forbidden' } } })
const ready = () => ({ canvasId: '123', contextId: 'ready', readiness: { phase: 'ready', version: '1', capabilities: { read: true, edit: true, run: true } } })
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const render = () => root.render(createElement(CanvasTab, { useTabInfo: () => ({ tab: fixture.tab }), references: {} as never, referenceSessionId: 'session', t: (key: string) => key } as never))
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fixture.frames.clear(); fixture.closed.mockReset(); fixture.info.mockReset()
  fixture.subscribe.mockReset(); fixture.tab.navigation = { revision: 1, params: {} }
  const runtime = { getContextInfo: fixture.info, subscribeReadiness: fixture.subscribe,
    closeFailedInvitationContext: fixture.closed.mockResolvedValue(true) }
  window.__INSIGHT_CANVAS_RUNTIME_V1__ = { ready: Promise.resolve(runtime as never), registerView: ({ viewId }) => {
    fixture.frames.add(viewId)
    return () => { fixture.frames.delete(viewId) }
  } }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove()
  delete window.__INSIGHT_CANVAS_RUNTIME_V1__; vi.unstubAllGlobals() })

it('releases a failed view before clearing its failed context and opening a new local view', async () => {
  fixture.info.mockReturnValue(failed())
  fixture.closed.mockImplementation(async () => { expect(fixture.frames.size).toBe(0); fixture.info.mockReturnValue(null) })
  await act(async () => render())
  const old = host.querySelector('iframe')?.getAttribute('src')
  fixture.tab.navigation = { revision: 2, params: { invitationId: 'fresh' } }
  await act(async () => render())
  expect(fixture.closed).toHaveBeenCalledExactlyOnceWith('123', 'old')
  expect(fixture.frames.size).toBe(1)
  expect(host.querySelector('iframe')?.getAttribute('src')).not.toBe(old)
})
it('does not release an already readable context when accepting another invitation', async () => {
  fixture.info.mockReturnValue(ready())
  await act(async () => render())
  const old = host.querySelector('iframe')?.getAttribute('src')
  fixture.tab.navigation = { revision: 2, params: { invitationId: 'fresh' } }
  await act(async () => render())
  expect(fixture.closed).not.toHaveBeenCalled()
  expect(host.querySelector('iframe')?.getAttribute('src')).toBe(old)
})
it('does not clear a context that changed before its view was removed', async () => {
  fixture.info.mockReturnValueOnce(failed()).mockReturnValue(ready())
  await act(async () => render())
  fixture.tab.navigation = { revision: 2, params: { invitationId: 'fresh' } }
  await act(async () => render())
  expect(fixture.closed).not.toHaveBeenCalled()
  expect(fixture.frames.size).toBe(1)
})
it('retains a protected context when the runtime refuses close', async () => {
  fixture.info.mockReturnValue(failed())
  fixture.closed.mockRejectedValue(new Error('busy'))
  await act(async () => render())
  fixture.tab.navigation = { revision: 2, params: { invitationId: 'fresh' } }
  await act(async () => render())
  expect(fixture.closed).toHaveBeenCalledExactlyOnceWith('123', 'old')
  expect(fixture.frames.size).toBe(1)
  expect(host.textContent).toContain('reopenFailed')
  fixture.closed.mockResolvedValueOnce(true)
  await act(async () => host.querySelector('button')!.click())
  expect(fixture.closed).toHaveBeenCalledTimes(2)
  expect(host.textContent).not.toContain('reopenFailed')
})

it('waits for the prior loading context to resolve before recovering its access failure', async () => {
  let notify = () => {}
  let info = { ...failed(), readiness: { ...failed().readiness, phase: 'loading' } }
  fixture.info.mockImplementation(() => info)
  const unsubscribe = vi.fn()
  fixture.subscribe.mockImplementation((_id: string, callback: () => void) => { notify = callback; return unsubscribe })
  await act(async () => render())
  fixture.tab.navigation = { revision: 2, params: { invitationId: 'fresh' } }
  await act(async () => render())
  expect(fixture.closed).not.toHaveBeenCalled()
  info = failed()
  await act(async () => notify())
  expect(fixture.closed).toHaveBeenCalledExactlyOnceWith('123', 'old')
  expect(unsubscribe).toHaveBeenCalled()
})

it('recovers an initial invitation under StrictMode', async () => {
  fixture.info.mockReturnValue(failed())
  fixture.tab.navigation = { revision: 2, params: { invitationId: 'fresh' } }
  fixture.closed.mockImplementation(async () => { fixture.info.mockReturnValue(null); return true })
  await act(async () => root.render(createElement(StrictMode, null, createElement(CanvasTab, {
    useTabInfo: () => ({ tab: fixture.tab }), references: {} as never, referenceSessionId: 'session', t: (key: string) => key,
  } as never))))
  expect(fixture.closed).toHaveBeenCalledExactlyOnceWith('123', 'old')
  expect(fixture.frames.size).toBe(1)
})
it('shows a retry prompt if the local runtime cannot start', async () => {
  window.__INSIGHT_CANVAS_RUNTIME_V1__ = { ready: Promise.reject(new Error('offline')), registerView: () => () => {} } as never
  fixture.tab.navigation = { revision: 2, params: { invitationId: 'fresh' } }
  await act(async () => render())
  expect(host.textContent).toContain('reopenFailed')
})
