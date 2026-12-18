/** Native notification lifecycle with an isolated Electron stand-in. */
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { InsightNotificationChannel } from '../src/desktop/notification-channel.ts'

class Notice extends EventEmitter {
  readonly show = vi.fn()
  readonly close = vi.fn()
}

function setup() {
  const notices: Notice[] = []
  const desktop = {
    active: vi.fn(() => true),
    focused: vi.fn(() => false),
    create: vi.fn((_options: { title: string; body: string }): Notice | undefined => {
      const notice = new Notice()
      notices.push(notice)
      return notice
    }),
    focus: vi.fn(),
    activate: vi.fn(),
  }
  const channel = new InsightNotificationChannel(desktop)
  const host = { stopping: vi.fn(() => false) }
  const receive = channel.attach({ connected: true }, host)
  const update = (current: string | null, ...approvals: object[]) => { channel.update({ current, approvals }) }
  return { channel, desktop, receive, host, notices, update }
}

const result = { kind: 'insight-notification', sessionId: 'a', title: '导出完成', body: '打开会话查看文件' }
const approval = { kind: 'approval', sessionId: 'b', key: 'request' }

it('suppresses the focused conversation only, and clears the reminder on returning to it', () => {
  const { channel, desktop, receive, update, notices } = setup()
  desktop.focused.mockReturnValue(true)
  update('a')
  receive(result)
  expect(notices).toHaveLength(0)
  update('b')
  receive(result)
  expect(desktop.create).toHaveBeenCalledWith({ title: '导出完成', body: '打开会话查看文件' })
  expect(desktop.focus).not.toHaveBeenCalled()
  desktop.focused.mockReturnValue(false)
  update('a')
  expect(notices[0]!.close).not.toHaveBeenCalled()
  desktop.focused.mockReturnValue(true)
  channel.focused()
  expect(notices[0]!.close).toHaveBeenCalledOnce()
})

it('replaces and withdraws approvals without reviving stale click handlers', () => {
  const { desktop, update, notices } = setup()
  update('a', approval)
  update('c', approval)
  expect(notices).toHaveLength(1)
  update('c', { ...approval, kind: 'plan-review', key: 'next' })
  expect(notices[0]!.close).toHaveBeenCalledOnce()
  expect(desktop.create.mock.calls.map(([options]) => options.title)).toEqual(['需要你的审批', '计划等待审批'])
  notices[0]!.emit('click')
  update('b')
  expect(notices[1]!.close).toHaveBeenCalledOnce()
  notices[1]!.emit('click')
  expect(desktop.activate).not.toHaveBeenCalled()
})

it('does not withdraw a newer Host notification when a pending reminder settles', () => {
  const { desktop, receive, update, notices } = setup()
  update(null, approval)
  receive({ ...result, sessionId: approval.sessionId })
  update(null)
  expect(notices[0]!.close).toHaveBeenCalledOnce()
  expect(notices[1]!.close).not.toHaveBeenCalled()
  notices[1]!.emit('click')
  expect(desktop.activate).toHaveBeenCalledWith('b')
})

it('keeps a click through a document reload but discards old Host and account events', () => {
  const { channel, desktop, receive, update, notices } = setup()
  update(null)
  receive({ ...result, title: '任务执行失败' })
  expect(desktop.create.mock.calls[0]?.[0].title).toBe('任务执行失败')
  channel.navigating()
  notices[0]!.emit('click')
  expect(desktop.focus).toHaveBeenCalledOnce()
  expect(desktop.activate).not.toHaveBeenCalled()
  update('b', approval)
  expect(desktop.activate.mock.calls).toEqual([['a']])
  channel.reset()
  channel.attach({ connected: true }, { stopping: () => false })
  receive(result)
  update(null)
  notices[1]!.emit('click')
  expect(notices).toHaveLength(2)
  expect(desktop.activate).toHaveBeenCalledOnce()
  update(null, approval)
  desktop.active.mockReturnValue(false)
  notices[2]!.emit('click')
  expect(desktop.activate).toHaveBeenCalledOnce()
})

it('rejects untrusted fields and contains notification failures without stopping the Host', () => {
  const { channel, desktop, receive, notices, host } = setup()
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    expect(receive({ type: 'ready' })).toBe(false)
    for (const invalid of [{ title: ' ' }, { body: 'two\nlines' }, { title: 'x'.repeat(129) }, { url: 'https://example.org' }]) {
      expect(receive({ ...result, ...invalid })).toBe(true)
    }
    expect(() => { channel.update({ current: null, approvals: [{ ...approval, title: 'untrusted' }] }) }).toThrow()
    expect(() => { channel.update({ current: null, approvals: [{ ...approval, key: '' }] }) }).toThrow()
    expect(desktop.create).not.toHaveBeenCalled()
    desktop.create.mockReturnValueOnce(undefined).mockImplementationOnce(() => { throw new Error('disabled') })
    for (let attempt = 0; attempt < 3; attempt++) expect(receive(result)).toBe(true)
    notices[0]!.emit('failed')
    notices[0]!.emit('click')
    expect(desktop.focus).not.toHaveBeenCalled()
    host.stopping.mockReturnValue(true)
    receive(result)
    expect(desktop.create).toHaveBeenCalledTimes(3)
  } finally { warning.mockRestore() }
})
