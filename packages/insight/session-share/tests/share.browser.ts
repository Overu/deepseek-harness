import { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { webcrypto } from 'node:crypto'
import { unzipSync, strFromU8 } from 'fflate'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { launchWebScaffold, seedSession, type WebScaffold } from '../../../../apps/web/tests/scaffold.ts'
import { newEnglishPage } from '../../../../apps/web/tests/support.ts'

const root = new URL('../../../../', import.meta.url)
let scaffold: WebScaffold
let published: string
let closed = false
let browser: Browser
let page: Page

async function readPublished(link: string): Promise<string> {
  const url = new URL(link)
  const [, version, issued, id, encodedKey] = url.hash.split('/')
  if (!version || !issued || !id || !encodedKey) throw new Error('Missing share link fields')
  const object = new URL(`sessions/v1/${id}.zip`, url)
  object.hash = ''
  const response = await page.request.get(object.href)
  expect(response.status()).toBe(200)
  const bytes = await response.body()
  expect(bytes[0]).toBe(1)
  const key = await webcrypto.subtle.importKey('raw', Buffer.from(encodedKey, 'base64url'), 'AES-GCM', false, ['decrypt'])
  const plaintext = await webcrypto.subtle.decrypt({
    name: 'AES-GCM', iv: bytes.subarray(1, 13), additionalData: Buffer.from(`${version}/${issued}/${id}`),
  }, key, bytes.subarray(13))
  const files = unzipSync(new Uint8Array(plaintext))
  const log = files['session.v4.jsonl']
  if (!log) throw new Error('Missing root session log')
  return strFromU8(log)
}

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
  await page.getByText('The encrypted ZIP includes subagent sessions', { exact: false }).waitFor()
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
  expect(await cancel.evaluate(button => document.activeElement === button)).toBe(true)
  await cancel.click()
  expect(publications).toBe(0)
  await page.evaluate(() => {
    let value = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        async writeText(text: string) { value = text },
        async readText() { return value },
      },
    })
  })
  await trigger.click()
  await page.getByRole('button', { name: 'Confirm sharing' }).click()
  const link = page.getByRole('textbox', { name: 'Copy the share link' })
  await link.waitFor({ timeout: 30_000 })
  const first = await link.inputValue()
  published = first
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(first)
  await page.evaluate(() => navigator.clipboard.writeText(''))
  const copy = page.getByRole('dialog').getByRole('button', { name: 'Copy', exact: true })
  await copy.click()
  await page.getByRole('button', { name: 'Copied', exact: true }).waitFor({ timeout: 3000 })
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(first)
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException('Denied', 'NotAllowedError') }
  })
  await copy.click({ timeout: 5000 })
  await page.getByText('Could not copy the link. Copy the selected text manually.').waitFor({ timeout: 3000 })
  expect(await link.evaluate((input: HTMLInputElement) =>
    input.selectionStart === 0 && input.selectionEnd === input.value.length)).toBe(true)
  await page.evaluate(() => Reflect.deleteProperty(navigator, 'clipboard'))
  expect(publications).toBe(1)
  const firstSnapshot = await readPublished(first)
  expect(firstSnapshot).toContain('DONE')
  const viewer = await browser.newPage()
  await viewer.goto(first)
  await viewer.getByText('DONE', { exact: true }).waitFor({ timeout: 15000 })
  await viewer.locator('[data-turn-process]').first().click()
  await viewer.getByRole('button', { name: '已读取文件' }).first().click()
  expect(await viewer.locator('[data-tool="read"]').count()).toBeGreaterThan(0)
  await viewer.getByRole('button', { name: '轨迹', exact: true }).click()
  await viewer.locator('[data-trajectory-scroll]').getByText('a.txt', { exact: false }).first().waitFor()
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
  const secondSnapshot = await readPublished(await link.inputValue())
  expect(secondSnapshot).toContain('Second question')
  expect(secondSnapshot).toContain('Second answer')
  expect(await readPublished(first)).toEqual(firstSnapshot)
  await viewer.goto(await link.inputValue())
  await viewer.getByText('Second answer', { exact: true }).waitFor({ timeout: 15000 })
  await viewer.goto(first)
  await viewer.getByText('DONE', { exact: true }).waitFor({ timeout: 15000 })
  expect(await viewer.getByText('Second answer', { exact: true }).count()).toBe(0)
  await viewer.close()
  await close.click()
})

it('opens a ZIP from the session export endpoint in the local viewer', async () => {
  const response = await scaffold.hostFetch('/api/session.export?sessionId=share-session-e2e&includeDescendants=true')
  expect(response.status).toBe(200)
  const viewer = await browser.newPage({ viewport: { width: 390, height: 780 } })
  const external: string[] = []
  await viewer.route('https://invalid.test/**', (route) => {
    external.push(route.request().url())
    return route.abort()
  })
  try {
    await viewer.goto(new URL('./', published).href)
    await viewer.locator('#archive').setInputFiles({
      name: 'session.zip', mimeType: 'application/zip', buffer: Buffer.from(await response.arrayBuffer()),
    })
    await viewer.getByText('DONE', { exact: true }).waitFor({ timeout: 6500 })
    await viewer.locator('strong').filter({ hasText: 'Second answer' }).waitFor({ timeout: 6500 })
    expect(external).toEqual([])
    expect(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(await viewer.locator('[data-slot-error]').count()).toBe(0)
  } finally { await viewer.close() }
})

it('requires owner request headers and consumes each confirmation only once', async () => {
  const sessionId = 'share-session-e2e'
  const post = (op: string, body: object, format = 'session-zip') => scaffold.hostFetch('/api/insight/session-share/' + op, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...format ? { 'x-insight-share': format } : {} },
    body: JSON.stringify(body),
  })
  expect((await post('prepare', { sessionId }, '')).status).toBe(403)
  expect((await post('prepare', { sessionId }, '1')).status).toBe(403)
  expect((await post('prepare', { sessionId, directory: '/tmp' })).status).toBe(400)
  const confirmation: unknown = await (await post('prepare', { sessionId })).json()
  if (!confirmation || typeof confirmation !== 'object' || !('ticket' in confirmation)) throw new Error('Missing confirmation')
  const { ticket } = confirmation
  const wrong = await post('publish', { sessionId: 'other', ticket })
  expect(await wrong.json()).toEqual({ code: 'changed' })
  const replay = await post('publish', { sessionId, ticket })
  expect(await replay.json()).toEqual({ code: 'expired' })
})

it('withholds a share link when a credential appears outside the visible messages', async () => {
  const session = scaffold.ctx.sessions.get(SessionId('share-session-e2e'))
  if (!session) throw new Error('Expected the selected session to be active')
  session.append('session/title', { title: 'sk-' + 'x'.repeat(32), messageSeqs: [], source: { kind: 'user' } })
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm sharing' }).click()
  await page.getByText('Check the session logs and attachments for credentials before sharing.').waitFor({ timeout: 6500 })
  expect(await page.getByRole('textbox', { name: 'Copy the share link' }).count()).toBe(0)
})

it('serves snapshots after shutdown and disables production publication without an account service', async () => {
  await scaffold.close()
  closed = true
  expect(await readPublished(published)).toContain('DONE')
  const viewer = await browser.newPage()
  try {
    await viewer.goto(published)
    await viewer.getByText('DONE', { exact: true }).waitFor({ timeout: 15000 })
  } finally { await viewer.close() }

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
