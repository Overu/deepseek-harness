import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { createRequire } from 'node:module'
import { createCanvasInvitations } from '../src/client/canvas-invitations.ts'
import { listenForCanvasInvitations } from '../src/client/canvas-invitation-entry.ts'

const url = 'https://dynsight.insight-aigc.com/canvas-invite#token=hidden.example'

async function dialogModule() {
  const result = await build({ entryPoints: [new URL('../src/client/CanvasInvitationDialog.tsx', import.meta.url).pathname],
    bundle: true, write: false, format: 'cjs', platform: 'browser', jsx: 'automatic', external: ['react', 'react/*', '@deepseek-ai/*'] })
  const exports = {}
  const require = createRequire(import.meta.url)
  const load = name => name === '@deepseek-ai/dsh-client-ui-primitives/client' ? {
    Button: 'button',
    Modal: ({ title, children, footer }) => createElement('div', { role: 'dialog' }, title, children, footer),
  } : require(name)
  const module = { exports }
  runInNewContext(result.outputFiles[0].text, { module, exports, require: load })
  return module.exports
}

test('a paste is intercepted before the composer, consent opens the native resource and other text stays in chat', async t => {
  const { CanvasInvitationDialog, invitationZh } = await dialogModule()
  const { window } = new JSDOM('<main data-conversation-session="s"><div data-composer-input contenteditable="true">draft</div><a>Invite</a></main><aside></aside>')
  const { document } = window
  class Transfer {
    files = []
    items = { add: file => this.files.push(file) }
    setData(_, value) { this.text = value }
    getData() { return this.text }
  }
  class Paste extends window.Event {
    constructor(type, options) { super(type, options); this.clipboardData = options.clipboardData }
  }
  const values = { window, document, Element: window.Element, DataTransfer: Transfer, ClipboardEvent: Paste, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, globalThis[key]]))
  Object.assign(globalThis, values)
  const root = createRoot(document.querySelector('aside'))
  const received = [], actions = []
  const invitations = createCanvasInvitations({
    session: () => 's', open: address => actions.push(address),
    reference: id => { actions.push(['quote', id]); return true },
    preview: async () => {
      actions.push('preview')
      return { relationship: 'PENDING', canvasName: 'Storyboard', permission: 'EDITOR', canExecute: true, canBackup: true,
        inviterDisplayName: 'Alex', expiresAt: '2030-01-01T00:00:00Z',
        accept: async () => { actions.push('accept'); return '17' }, decline: async () => actions.push('decline') }
    },
  })
  const stop = listenForCanvasInvitations(document, () => 's', invitations.route)
  t.after(async () => {
    stop()
    await act(async () => root.unmount())
    window.close()
    Object.assign(globalThis, previous)
  })
  const input = document.querySelector('[data-composer-input]')
  input.addEventListener('paste', event => received.push([event.clipboardData.getData('text/plain'), event.clipboardData.files.length]))
  const paste = (text, file) => {
    const clipboardData = new Transfer()
    clipboardData.setData('text/plain', text)
    if (file) clipboardData.items.add(file)
    return input.dispatchEvent(new Paste('paste', { clipboardData, bubbles: true, cancelable: true }))
  }
  const button = label => [...document.querySelectorAll('button')].find(item => item.textContent === label)
  await act(async () => root.render(createElement(CanvasInvitationDialog, { invitations,
    t: (key, params) => invitationZh[key].replace('{name}', params?.name).replace('{date}', params?.date) })))
  await act(async () => { assert.equal(paste(url), false) })
  assert.deepEqual(received, [])
  assert.deepEqual(actions, ['preview'])
  assert.match(document.body.textContent, /Alex/)
  assert.match(document.body.textContent, /Storyboard/)
  assert.doesNotMatch(document.body.textContent, /hidden\.example/)
  assert.equal(input.textContent, 'draft')
  await act(async () => button('接受并打开画布').click())
  assert.deepEqual(actions, ['preview', 'accept', 'dsh-resource://canvas/17', ['quote', '17']])
  assert.equal(document.querySelector('[role=dialog]'), null)
  await act(async () => { paste('正文 ' + url + '，保留', new window.File(['x'], 'note.txt')) })
  assert.deepEqual(received, [['正文 ，保留', 1]])
  await act(async () => button('取消').click())
  const link = document.querySelector('a')
  link.href = url
  await act(async () => { assert.equal(link.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })), false) })
  await act(async () => button('拒绝邀请').click())
  assert.deepEqual(actions.slice(4), ['preview', 'preview', 'decline'])
  paste('https://example.org/')
  assert.deepEqual(received.at(-1), ['https://example.org/', 0])
  stop()
  paste(url)
  assert.deepEqual(received.at(-1), [url, 0])
})
