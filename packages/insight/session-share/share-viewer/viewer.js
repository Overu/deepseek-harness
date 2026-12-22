import { marked } from './marked.js'

const status = document.querySelector('#status')
const container = document.querySelector('#messages')
const limit = 8 * 1024 * 1024
const allowed = new Set(['P', 'BR', 'PRE', 'CODE', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'STRONG', 'EM', 'DEL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD'])
const lifetime = 7 * 24 * 60 * 60
let active

// Keep literal HTML readable and prevent resource requests even in the detached document.
marked.use({
  renderer: {
    html: ({ text }) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    image: () => '[图片未分享]',
  },
})

function decode(value, length) {
  if (value.length !== Math.ceil(length * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('invalid link')
  const raw = atob(value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '='))
  const bytes = Uint8Array.from(raw, char => char.charCodeAt(0))
  if (bytes.length !== length || btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') !== value) throw new Error('invalid link')
  return bytes
}

function safeMarkdown(text) {
  const parsed = new DOMParser().parseFromString(marked.parse(text, { async: false, gfm: true }), 'text/html')
  function clean(node) {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent ?? '')
    if (node.nodeType !== Node.ELEMENT_NODE) return document.createDocumentFragment()
    if (['SCRIPT', 'STYLE', 'IFRAME', 'SVG', 'IMG'].includes(node.tagName)) return document.createDocumentFragment()
    const output = allowed.has(node.tagName) ? document.createElement(node.tagName.toLowerCase()) : document.createDocumentFragment()
    for (const child of node.childNodes) output.append(clean(child))
    return output
  }
  const fragment = document.createDocumentFragment()
  for (const child of parsed.body.childNodes) fragment.append(clean(child))
  return fragment
}

async function readBytes(response, maximum) {
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > maximum) {
    throw new Error('invalid response')
  }
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      if (size > maximum) throw new Error('data')
      chunks.push(next.value)
    }
  } finally {
    await reader.cancel()
  }
  const data = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength }
  return data
}

async function decrypt(data, keyBytes, context) {
  if (data.length < 29 || data[0] !== 1) throw new Error('invalid snapshot')
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt'])
  const plaintext = await crypto.subtle.decrypt({
    name: 'AES-GCM',
    iv: data.slice(1, 13),
    additionalData: new TextEncoder().encode(context),
  }, key, data.slice(13))
  const snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext))
  const validMessage = message => message && (message.role === 'user' || message.role === 'assistant')
    && typeof message.text === 'string' && (message.interrupted === undefined || message.interrupted === true)
  if (snapshot.version !== 1 || !Array.isArray(snapshot.messages) || !snapshot.messages.length
    || snapshot.messages.length > 10000 || !snapshot.messages.every(validMessage)) throw new Error('invalid messages')
  return snapshot.messages
}

function render(messages) {
  const result = document.createDocumentFragment()
  for (const message of messages) {
    const article = document.createElement('article')
    article.className = 'message ' + message.role
    const role = document.createElement('div')
    role.className = 'role'
    role.textContent = message.role === 'user' ? '用户' : '助手'
    const content = document.createElement('div')
    content.className = 'content'
    content.append(safeMarkdown(message.text))
    article.append(role, content)
    if (message.interrupted) {
      const label = document.createElement('div')
      label.className = 'interrupted'
      label.textContent = '回答已中断'
      article.append(label)
    }
    result.append(article)
  }
  return result
}

async function load() {
  active?.abort()
  active = new AbortController()
  const { signal } = active
  container.replaceChildren()
  status.textContent = '正在加载会话…'
  try {
    const parts = location.hash.split('/')
    if (parts.length !== 5 || parts[0] !== '#' || parts[1] !== 'v1' || !/^[1-9]\d{0,12}$/.test(parts[2])) throw new Error('invalid link')
    const [, version, timestamp, id, encodedKey] = parts
    const issued = Number(timestamp)
    decode(id, 16)
    const keyBytes = decode(encodedKey, 32)
    const started = performance.now()
    const options = { cache: 'no-store', redirect: 'error', credentials: 'omit', signal }
    const base = new URL('./', location.href)
    const response = await fetch(new URL('share-config.json', base), options)
    const now = Date.parse(response.headers.get('date') ?? '') / 1000
    if (!Number.isFinite(now) || issued > now + 1 || Number(response.headers.get('age')) !== 0) throw new Error('time')
    const config = JSON.parse(new TextDecoder().decode(await readBytes(response, 4096)))
    if (config.version !== 1 || typeof config.dataPath !== 'string' || !/^(?:[A-Za-z0-9_-]+\/)+$/.test(config.dataPath)) {
      throw new Error('config')
    }
    const expired = () => {
      signal.throwIfAborted()
      if (now + (performance.now() - started) / 1000 - issued < lifetime) return false
      status.textContent = '该分享已过期，请联系分享者重新分享。'
      return true
    }
    if (expired()) return
    if (config.dataBaseUrl !== undefined && (typeof config.dataBaseUrl !== 'string'
      || !/^https:\/\/[a-z0-9.-]+\/(?:[A-Za-z0-9_-]+\/)*$/u.test(config.dataBaseUrl))) throw new Error('data URL')
    const url = new URL(config.dataPath + id + '.bin', config.dataBaseUrl ?? base)
    const data = await readBytes(await fetch(url, options), limit + 29)
    if (expired()) return
    const messages = await decrypt(data, keyBytes, version + '/' + timestamp + '/' + id)
    if (expired()) return
    const result = render(messages)
    if (expired()) return
    container.replaceChildren(result)
    status.textContent = ''
  } catch {
    if (!signal.aborted) status.textContent = '无法查看此分享，请检查链接或稍后重试。'
  }
}

window.addEventListener('hashchange', load)
window.addEventListener('pagehide', () => {
  active?.abort()
  container.replaceChildren()
})
window.addEventListener('pageshow', event => { if (event.persisted) void load() })
void load()
