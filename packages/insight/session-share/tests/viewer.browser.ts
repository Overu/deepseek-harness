/** Browser replay of a recorded Session against the independently built static Viewer. */
import { randomBytes, webcrypto } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import production from '../src/config/production.json'

let browser: Browser
let archive: Buffer
let illustrated: Buffer
const origin = 'https://viewer.example.test'
const base = production.dataBaseUrl
const id = randomBytes(16).toString('base64url')
const rawKey = randomBytes(32)
const issued = Math.floor(Date.now() / 1000)
const fragment = `#/v1/${issued}/${id}/${rawKey.toString('base64url')}`
const output = 'Read all three files.'

beforeAll(async () => {
  browser = await chromium.launch()
  const fixture = await readFile(new URL('../../../../snapshots/web/code-language/session.v4.jsonl', import.meta.url), 'utf8')
  const rows = fixture.trimEnd().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
  const header = { ...rows[0], id: 'viewer-test' }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64')
  const user = rows.find(row => row.type === 'user/message')?.data as { content: object[] }
  user.content.push({ type: 'image', attachment: { attachmentId: 'test-image', mediaType: 'image/png', bytes: png.length, width: 1, height: 1 } })
  const serialize = (metadata: object) => [
    metadata, ...rows.slice(1).map((row, seq) => ({ ...row, seq, time: (issued + seq) * 1000 })),
  ].map(row => JSON.stringify(row)).join('\n') + '\n'
  const log = serialize(header)
  const child = log.replace('viewer-test', 'child').replaceAll(output, 'Child reply.')
  archive = Buffer.from(zipSync({
    'session.v4.jsonl': strToU8(log),
    'media/test-image.png': png,
    'subagents/child/session.v4.jsonl': strToU8(child),
  }))

  const call = rows.find(row => row.type === 'assistant/message')?.data as { message: { content: { type: string; name: string; arguments: string }[] } }
  const read = call.message.content.find(block => block.type === 'tool-call')
  if (!read) throw new Error('Missing fixture tool call')
  read.name = 'read_image'
  read.arguments = JSON.stringify({ file_path: 'scenes/scene1.png' })
  const result = rows.find(row => row.type === 'tool/result')?.data as { meta: object; message: { content: object[] } }
  result.meta = { path: '/workspace/scenes/scene1.png' }
  result.message.content = [{ type: 'image', attachment: { attachmentId: 'scene', mediaType: 'image/png', bytes: png.length, width: 1, height: 1 } }]
  const summary = output + '\n\n![场景1](scenes/scene1.png)\n\n![同名文件](other/scene1.png)'
  const illustratedLog = serialize({ ...header, cwd: '/workspace' }).replace(JSON.stringify(output), JSON.stringify(summary))
  illustrated = Buffer.from(zipSync({
    'session.v4.jsonl': strToU8(illustratedLog),
    'media/test-image.png': png,
    'media/scene.png': png,
    'subagents/child/session.v4.jsonl': strToU8(illustratedLog.replace('viewer-test', 'child').replace('read_image', 'read')),
  }))
})

afterAll(async () => { await browser?.close() })

async function viewer(build = 'viewer'): Promise<Page> {
  const page = await browser.newPage()
  page.setDefaultTimeout(6500)
  await page.route(`${origin}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1) || 'index.html'
    if (!['index.html', 'viewer.js', 'style.css', 'share-config.json'].includes(name)) return route.abort()
    return route.fulfill({
      path: fileURLToPath(new URL(`../dist/${build}/${name}`, import.meta.url)),
      headers: { date: new Date().toUTCString() },
    })
  })
  return page
}

it('opens a local archive, expands a native read card and switches to the trajectory ledger', async () => {
  const page = await viewer()
  const requests: string[] = []
  try {
    await page.goto(origin)
    page.on('request', request => requests.push(request.url()))
    const button = page.getByRole('button', { name: '打开 Session', exact: true })
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()])
    await chooser.setFiles({ name: 'broken.zip', mimeType: 'application/zip', buffer: Buffer.from('broken') })
    await page.getByText('无法打开会话', { exact: false }).waitFor()
    const input = page.locator('#archive')
    const file = { name: 'session.zip', mimeType: 'application/zip', buffer: archive }
    await input.setInputFiles(file)
    await page.getByText(output, { exact: true }).waitFor()
    expect(await button.count()).toBe(0)
    const image = page.locator('[data-message-attachments] img')
    await image.waitFor()
    await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(1)
    await page.locator('[data-turn-process]').first().click()
    await page.getByRole('button', { name: '已读取文件' }).first().click()
    const tools = page.locator('[data-tool="read"]')
    expect(await tools.count()).toBe(3)
    await tools.first().locator('[data-disclosure-row]').first().click()
    await tools.first().getByText('Greeter', { exact: false }).first().waitFor()
    await page.getByRole('button', { name: '轨迹', exact: true }).click()
    await page.locator('[data-trajectory-scroll]').getByText('sample.pyi', { exact: false }).first().waitFor()
    await page.getByRole('button', { name: '对话', exact: true }).click()
    await page.getByText(output, { exact: true }).waitFor()
    await page.getByRole('combobox', { name: '选择会话' }).selectOption('child')
    await page.getByText('Child reply.', { exact: true }).waitFor()
    expect(await button.count()).toBe(0)
    expect(await page.locator('[data-slot-error], textarea, [contenteditable=true]').count()).toBe(0)
    expect(requests.filter(url => !url.startsWith('blob:'))).toEqual([])
  } finally { await page.close() }
})

it('previews Markdown images from read_image by session and full path, including the lightbox', async () => {
  const page = await viewer()
  try {
    await page.goto(origin)
    await page.locator('#archive').setInputFiles({ name: 'session.zip', mimeType: 'application/zip', buffer: illustrated })
    const image = page.locator('img[alt="场景1"]')
    await image.waitFor()
    await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(1)
    const url = await image.getAttribute('src')
    expect(url).toMatch(/^blob:/u)
    expect(await page.evaluate(async src => (await fetch(String(src))).ok, url)).toBe(true)
    await page.getByText('图片无法预览 · 同名文件').waitFor()
    await image.click()
    const preview = page.getByRole('dialog', { name: '图片预览' })
    expect(await preview.locator('img').getAttribute('src')).toBe(url)
    await page.keyboard.press('Escape')
    await preview.waitFor({ state: 'hidden' })
    const sessions = page.getByRole('combobox', { name: '选择会话' })
    await sessions.selectOption('child')
    await page.getByText('图片无法预览 · 场景1').waitFor()
    await sessions.selectOption('viewer-test')
    expect(await image.getAttribute('src')).toBe(url)
    await page.goto(origin + '/#invalid')
    await page.getByText('无法查看此分享', { exact: false }).waitFor()
    expect(await page.evaluate(async src => fetch(String(src)).then(() => true, () => false), url)).toBe(false)
  } finally { await page.close() }
})

it.each(['viewer-test', 'viewer'])('decrypts an OSS ZIP in %s without sending its key or cookies', async (build) => {
  const page = await viewer(build)
  const requests: string[] = []
  const iv = randomBytes(12)
  const key = await webcrypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt'])
  const encrypted = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: Buffer.from(`v1/${issued}/${id}`) }, key, archive)
  const bytes = Buffer.concat([Buffer.from([1]), iv, Buffer.from(encrypted)])
  await page.context().addCookies([{ name: 'fixture', value: 'test', url: base, secure: true, sameSite: 'None' }])
  await page.route(`${base}**`, async (route) => {
    const request = route.request()
    requests.push(request.url())
    const headers = await request.allHeaders()
    if (headers.cookie || headers.referer || headers.origin !== origin) return route.abort()
    return route.fulfill({ body: bytes, headers: { 'access-control-allow-origin': origin } })
  })
  try {
    await page.goto(origin + '/' + fragment)
    await page.getByText(output, { exact: true }).waitFor()
    expect(requests).toEqual([`${base}sessions/v1/${id}.zip`])
    expect(await page.getByRole('button', { name: '打开 Session' }).count()).toBe(0)
    await page.goto(origin + '/' + fragment.replace(String(issued), String(issued - 1)))
    await page.getByText('无法查看此分享', { exact: false }).waitFor()
    expect(await page.locator('[data-chat-flow]').count()).toBe(0)
    expect(requests).toHaveLength(2)
  } finally { await page.close() }
})

it('rejects stale, expired and untrusted configurations before reading session data', async () => {
  const page = await viewer()
  const requests: string[] = []
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin) return route.fallback()
    requests.push(url.href)
    return route.abort()
  })
  try {
    for (const [elapsed, age, dataBaseUrl, message] of [
      [604800, 0, base, '该分享已过期'],
      [1, 90, base, '无法查看此分享'],
      [1, 0, 'https://untrusted.example.com/', '无法查看此分享'],
    ] as const) {
      await page.route('**/share-config.json', route => route.fulfill({
        headers: { date: new Date((issued + elapsed) * 1000).toUTCString(), age: String(age) },
        json: { version: 1, dataPath: 'sessions/v1/', dataBaseUrl },
      }))
      await page.goto(`${origin}/?case=${age}-${elapsed}${fragment}`)
      await page.getByText(message, { exact: false }).waitFor()
      await page.unroute('**/share-config.json')
    }
    expect(requests).toEqual([])
  } finally { await page.close() }
})
