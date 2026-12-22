import { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { launchWebScaffold, seedSession, type WebScaffold } from '../../../../apps/web/tests/scaffold.ts'
import { newEnglishPage } from '../../../../apps/web/tests/support.ts'
import { publish, resolveSite } from '../src/host/site.ts'
import { authority, uploadFixture } from './oss-fixture.ts'

const root = new URL('../../../../', import.meta.url)
let scaffold: WebScaffold
let published: string
let closed = false
let browser: Browser
let page: Page

const options = {
  profile: { packages: [{ dir: fileURLToPath(new URL('../', import.meta.url)), enabled: true }] },
  extraOverlayPath: fileURLToPath(new URL('apps/web/tests/pin-browse-picker.overlay.yml', root)),
}

beforeAll(async () => {
  vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', 'test')
  vi.stubEnv('DSH_INSIGHT_SHARE_LOCAL', '1')
  scaffold = await launchWebScaffold(options)
  const fixture = await readFile(new URL('snapshots/web/seeded-history/session.v3.jsonl', root), 'utf8')
  await seedSession(scaffold, fixture, 'share-session-e2e')
  browser = await chromium.launch()
  page = await newEnglishPage(browser)
  await page.goto(scaffold.authenticatedUrl)
  await page.locator('[role="treeitem"]').first().click({ timeout: 30_000 })
  await page.locator('[role="treeitem"]').nth(1).click({ timeout: 10_000 })
  await page.getByText('DONE', { exact: true }).waitFor({ timeout: 15_000 })
})

afterAll(async () => {
  await browser?.close()
  if (!closed) await scaffold?.close()
  vi.unstubAllEnvs()
})

it('confirms before publishing and opens independent share links', async () => {
  let publications = 0
  page.on('request', (request) => { if (request.url().endsWith('/session-share/publish')) publications++ })
  const trigger = page.getByRole('button', { name: 'Share', exact: true })
  await trigger.click()
  await page.getByRole('heading', { name: 'Share the entire session?' }).waitFor()
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
  expect(await cancel.evaluate(button => document.activeElement === button)).toBe(true)
  await cancel.click()
  expect(publications).toBe(0)
  await trigger.click()
  await page.getByRole('button', { name: 'Confirm sharing' }).click()
  const link = page.getByRole('textbox', { name: 'Copy the share link' })
  await link.waitFor({ timeout: 30_000 })
  const first = await link.inputValue()
  published = first
  const viewer = await browser.newPage()
  expect(publications).toBe(1)
  await viewer.goto(first)
  await viewer.getByText('DONE', { exact: true }).waitFor({ timeout: 15_000 })
  const transcript = await viewer.locator('article .content').allTextContents()
  expect(transcript.map(text => text.trim())).toMatchInlineSnapshot(`
    [
      "Use the read tool twice in one assistant message: read a.txt and b.txt. Then reply with the single word DONE and stop.",
      "DONE",
    ]
  `)
  const close = page.getByRole('button', { name: 'Close', exact: true })
  await close.click()
  await trigger.click()
  await page.getByRole('heading', { name: 'Share the entire session?' }).waitFor()
  const session = scaffold.ctx.sessions.get(SessionId('share-session-e2e'))
  if (!session) throw new Error('Expected the selected session to be active')
  session.append('turn/start', { turn: 2 })
  session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: 'Second question' }],
  }), { surfaceOp: 'append' })
  session.append('step/start', { turn: 2, step: 1 })
  session.append('assistant/message', {
    turn: 2, step: 1, stream: [],
    message: createMessage({
      role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture' },
      content: [{ type: 'text', text: '**Second answer**\n\n![external](https://invalid.test/image.png)' }],
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 2, step: 1 })
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  await page.getByRole('button', { name: 'Confirm sharing' }).click()
  await page.getByText('The session or account changed. Start again.').waitFor({ timeout: 5000 })
  await close.click()
  await trigger.click()
  await page.getByRole('button', { name: 'Confirm sharing' }).click()
  await link.waitFor({ timeout: 30_000 })
  expect((await link.inputValue()) !== first).toBe(true)
  expect(publications).toBe(3)
  const second = await browser.newPage({ viewport: { width: 390, height: 840 } })
  await second.goto(await link.inputValue())
  await second.locator('strong').filter({ hasText: 'Second answer' }).waitFor({ timeout: 5000 })
  expect(await second.locator('article').count()).toBe(4)
  expect(await second.locator('img').count()).toBe(0)
  expect(await second.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await second.close()
  await viewer.reload()
  await viewer.getByText('DONE', { exact: true }).waitFor({ timeout: 5000 })
  expect(await viewer.locator('article').count()).toBe(2)
  const issued = Number(new URL(first).hash.split('/')[2])
  const config = '**/share-config.json'
  let reads = 0
  viewer.on('request', (request) => { if (request.url().endsWith('.bin')) reads++ })
  for (const [elapsed, age, expected] of [
    [604799, 0, 'DONE'],
    [604800, 0, '该分享已过期'],
    [10, 90, '无法查看此分享'],
  ] as const) {
    const before = reads
    await viewer.route(config, route => route.fulfill({
      headers: { date: new Date((issued + elapsed) * 1000).toUTCString(), age: String(age) },
      json: { version: 1, dataPath: 'sessions/v1/' },
    }))
    await viewer.reload()
    await viewer.getByText(expected, { exact: expected === 'DONE' }).waitFor({ timeout: 5000 })
    expect(reads - before).toBe(expected === 'DONE' ? 1 : 0)
    await viewer.unroute(config)
  }
  await viewer.goto(first.replace(`/${issued}/`, `/${issued - 1}/`))
  await viewer.getByText('无法查看此分享').waitFor({ timeout: 5000 })
  await viewer.waitForLoadState('networkidle')
  expect(await viewer.locator('article').count()).toBe(0)
  await viewer.close()
})

it('requires owner request headers and consumes each confirmation only once', async () => {
  const sessionId = 'share-session-e2e'
  const post = (op: string, body: object, authenticated = true) => scaffold.hostFetch('/api/insight/session-share/' + op, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authenticated ? { 'x-insight-share': '1' } : {} },
    body: JSON.stringify(body),
  })
  expect((await post('prepare', { sessionId }, false)).status).toBe(403)
  expect((await post('prepare', { sessionId, directory: '/tmp' })).status).toBe(400)
  const confirmation: unknown = await (await post('prepare', { sessionId })).json()
  if (!confirmation || typeof confirmation !== 'object' || !('ticket' in confirmation)) throw new Error('Missing confirmation')
  const { ticket } = confirmation
  const wrong = await post('publish', { sessionId: 'other', ticket })
  expect(await wrong.json()).toEqual({ code: 'changed' })
  const replay = await post('publish', { sessionId, ticket })
  expect(await replay.json()).toEqual({ code: 'expired' })
})

it('serves snapshots after shutdown and disables production publication without an account service', async () => {
  await scaffold.close()
  closed = true
  const viewer = await browser.newPage()
  await viewer.goto(published)
  await viewer.getByText('DONE', { exact: true }).waitFor({ timeout: 5000 })
  await viewer.close()

  vi.stubEnv('DSH_INSIGHT_SERVICE_ENVIRONMENT', 'production')
  const production = await launchWebScaffold(options)
  try {
    const status = await production.hostFetch('/api/insight/session-share/status')
    expect(await status.json()).toEqual({ enabled: false })
    const publish = await production.hostFetch('/api/insight/session-share/publish', { method: 'POST' })
    expect(await publish.json()).toEqual({ code: 'unavailable' })
  } finally {
    await production.close()
  }
})

it.each(['test', 'production'] as const)('decrypts a %s object across origins without sending the key or cookies', async (serviceEnvironment) => {
  const siteBaseUrl = serviceEnvironment === 'test' ? 'http://127.0.0.1:4173/' : 'https://viewer.example.com/view/'
  const site = resolveSite({ serviceEnvironment, siteBaseUrl })!
  const build = serviceEnvironment === 'test' ? 'viewer-test' : 'viewer'
  const { objects } = uploadFixture(site)
  let link: string
  try {
    link = await publish(site, [{ role: 'user', text: 'OSS snapshot' }], new AbortController().signal, authority)
  } finally {
    vi.unstubAllGlobals()
  }
  const viewer = await browser.newPage()
  try {
    const reads: string[] = []
    const unexpected: string[] = []
    await viewer.context().addCookies([{ name: 'fixture', value: 'test', url: site.dataBase.href, secure: true, sameSite: 'None' }])
    await viewer.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const bytes = objects.get(url.pathname)
      if (url.origin === site.dataBase.origin && bytes) {
        const headers = await request.allHeaders()
        reads.push(request.url())
        if (headers.origin !== site.base.origin || headers.cookie || headers.referer) return route.abort()
        return route.fulfill({
          body: bytes, contentType: 'application/octet-stream',
          headers: { 'access-control-allow-origin': site.base.origin },
        })
      }
      if (url.origin !== site.base.origin || !url.pathname.startsWith(site.base.pathname)) {
        unexpected.push(url.origin)
        return route.abort()
      }
      const file = url.pathname.slice(site.base.pathname.length) || 'index.html'
      if (!['index.html', 'viewer.js', 'marked.js', 'share-config.json', 'style.css'].includes(file)) return route.abort()
      return route.fulfill({
        path: fileURLToPath(new URL('../dist/' + build + '/' + file, import.meta.url)),
        headers: { date: new Date().toUTCString() },
      })
    })
    await viewer.goto(link)
    await viewer.getByText('OSS snapshot', { exact: true }).waitFor({ timeout: 5000 })
    expect(reads).toEqual([site.dataBase.origin + [...objects.keys()][0]!])
    const issued = Number(new URL(link).hash.split('/')[2])
    await viewer.route('**/share-config.json', route => route.fulfill({
      headers: { date: new Date((issued + 604800) * 1000).toUTCString() },
      json: { version: 1, dataPath: site.expectedDataPath, dataBaseUrl: site.dataBase.href },
    }))
    await viewer.reload()
    await viewer.getByText('该分享已过期').waitFor({ timeout: 5000 })
    expect(reads).toHaveLength(1)

    await viewer.route('**/share-config.json', route => route.fulfill({
      headers: { date: new Date().toUTCString() },
      json: { version: 1, dataPath: site.expectedDataPath, dataBaseUrl: 'https://untrusted.example.com/' },
    }))
    await viewer.reload()
    await viewer.getByText('无法查看此分享').waitFor({ timeout: 5000 })
    expect(unexpected).toEqual([])
    expect(reads).toHaveLength(1)
  } finally {
    await viewer.close()
  }
})
