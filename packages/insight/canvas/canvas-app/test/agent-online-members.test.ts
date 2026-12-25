// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { OnlineMembers } from '../src/collaboration/OnlineMembers'

it('opens the list of online members and closes it with Escape', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(OnlineMembers, {
      actor: '1', connected: true, synchronized: true,
      people: { status: 'AVAILABLE', userCount: 2, nextCursor: null, items: [
        { userId: '1', displayName: '本人', avatarUrl: null, connectionCount: 1 },
        { userId: '2', displayName: '同事', avatarUrl: null, connectionCount: 1 },
      ] },
    })))
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="查看协作者：2 人在线，已同步"]')!
    expect(trigger).not.toBeNull()
    await act(async () => trigger.click())
    expect(document.querySelector('[aria-label="协作者"]')?.textContent).toContain('本人（我）')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(document.querySelector('[aria-label="协作者"]')).toBeNull()
  } finally { await act(async () => root.unmount()); container.remove() }
})
