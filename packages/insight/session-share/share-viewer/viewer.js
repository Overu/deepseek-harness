/** Local files stay in this document. Only complete share links request an OSS object. */
import { readArchive, MAX_ARCHIVE } from '../src/viewer/archive.ts'
import { mountDesktop } from './desktop.jsx'
import './style.css'

const status = document.querySelector('#status')
const welcome = document.querySelector('#welcome')
const container = document.querySelector('#session')
const open = document.querySelector('#open')
const input = document.querySelector('#archive')
const lifetime = 7 * 24 * 60 * 60
const dark = matchMedia('(prefers-color-scheme: dark)')
const syncTheme = () => document.body.toggleAttribute('data-ds-dark-theme', dark.matches)
dark.addEventListener('change', syncTheme)
syncTheme()

function decode(value, length) {
  if (value.length !== Math.ceil(length * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('invalid link')
  const raw = atob(value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '='))
  const bytes = Uint8Array.from(raw, char => char.charCodeAt(0))
  if (bytes.length !== length || btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') !== value) throw new Error('invalid link')
  return bytes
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
  return new Uint8Array(plaintext)
}

async function download(hash, signal) {
  const parts = hash.split('/')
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
  const source = document.querySelector('#viewer').dataset.source
  if ((config.dataBaseUrl ?? '') + config.dataPath !== source) throw new Error('Unexpected data source')
  const url = new URL(source + id + '.zip', base)
  const data = await readBytes(await fetch(url, options), MAX_ARCHIVE + 29)
  if (expired()) return
  const bytes = await decrypt(data, keyBytes, version + '/' + timestamp + '/' + id)
  return { bytes, expired }
}

function start() {
  let active
  let unmount
  async function clear() {
    active?.abort()
    const dispose = unmount
    unmount = undefined
    container.hidden = true
    welcome.hidden = false
    await dispose?.()
  }
  async function load(file) {
    const hash = location.hash
    const cleared = clear()
    active = new AbortController()
    const { signal } = active
    open.hidden = true
    status.textContent = '正在加载会话…'
    try {
      await cleared
      signal.throwIfAborted()
      if (!hash && !file) {
        status.textContent = '选择导出的会话 ZIP 文件，内容仅在本地读取'
        open.hidden = false
        return
      }
      if (file && file.size > MAX_ARCHIVE) throw new Error('File too large')
      const source = hash ? await download(hash, signal) : { bytes: new Uint8Array(await file.arrayBuffer()) }
      if (!source || source.expired?.()) return
      const archive = await readArchive(source.bytes, signal)
      if (source.expired?.()) return
      const dispose = await mountDesktop(container, archive, signal)
      if (signal.aborted || source.expired?.()) {
        await dispose()
        return
      }
      unmount = dispose
      welcome.hidden = true
      container.hidden = false
    } catch {
      if (signal.aborted) return
      status.textContent = hash ? '无法查看此分享，请检查链接或稍后重试' : '无法打开会话，请选择有效的 Session ZIP 文件（最大 64 MiB）'
      open.hidden = !!hash
    }
  }
  open.addEventListener('click', () => input.click())
  input.addEventListener('change', () => {
    const file = input.files[0]
    input.value = ''
    if (file && !location.hash) void load(file)
  })
  window.addEventListener('hashchange', () => void load())
  window.addEventListener('pagehide', () => void clear())
  window.addEventListener('pageshow', event => { if (event.persisted) void load() })
  void load()
}
start()
