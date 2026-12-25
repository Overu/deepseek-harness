// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { CollaborationView, CollaborationViewState } from '../src/collaboration/view'

vi.mock('../legacy/src/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => children,
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', { role: 'dialog' }, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
}))
import { BackupPanel } from '../src/collaboration/BackupPanel'

it('waits for an explicit backup action and retains the original intent when the response is lost', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const record = { intent: { copyRequestId: 'copy-1', expectedCanvasVersion: '8', name: '测试 · 备份' }, result: null }
  const prepare = vi.fn(() => record)
  const resolve = vi.fn().mockRejectedValueOnce(new Error('网络中断')).mockResolvedValueOnce(record)
  let current = false
  const state = { backupAvailable: true } as CollaborationViewState
  const view: CollaborationView = {
    getState: () => state, subscribe: () => () => {},
    select: vi.fn(), change: vi.fn(), save: vi.fn(), discard: vi.fn(), release: vi.fn(), retry: vi.fn(), quota: vi.fn(),
    backup: {
      current: () => current ? record : null,
      prepare: (name) => {
        current = true; return prepare(name)
      },
      resolve,
      dismiss: vi.fn() },
  }
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  const button = (name: string) => [...container.querySelectorAll('button')].find(item => item.textContent === name)!
  try {
    await act(async () => root.render(createElement(BackupPanel, { collaboration: view, name: '测试', onClose: () => {} })))
    expect(prepare).not.toHaveBeenCalled()
    await act(async () => button('备份到我的空间').click())
    expect(prepare).toHaveBeenCalledWith('测试 · 备份')
    expect(resolve).toHaveBeenCalledWith(record, false, true)
    expect(container.textContent).toContain('网络中断')
    await act(async () => button('查询原备份').click())
    expect(resolve).toHaveBeenLastCalledWith(record, false, false)
    expect(prepare).toHaveBeenCalledOnce()
  } finally { await act(async () => root.unmount()); container.remove() }
})
