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

async function readPublishedFiles(link: string): Promise<Record<string, Uint8Array>> {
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
  return unzipSync(new Uint8Array(plaintext))
}

async function readPublished(link: string): Promise<string> {
  const log = (await readPublishedFiles(link))['session.v4.jsonl']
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
  const picker = page.getByRole('dialog', { name: 'Share session' })
  const full = picker.getByRole('radio', { name: 'Entire session' })
  const partial = picker.getByRole('radio', { name: 'Select turns' })
  const confirm = picker.getByRole('button', { name: 'Share entire session' })
  const selected = picker.getByRole('button', { name: 'Share selected' })
  const cancel = picker.getByRole('button', { name: 'Cancel', exact: true })
  const preparations: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/session-share/prepare')) preparations.push(request.headers()['x-insight-share'] ?? '')
  })
  await trigger.waitFor()
  expect(await trigger.innerText()).toBe('')
  expect(await trigger.locator('svg[data-icon*="share-outline"]').isVisible()).toBe(true)
  await trigger.click()
  await expect.poll(() => confirm.isEnabled()).toBe(true)
  expect(await full.isChecked()).toBe(true)
  expect(await picker.getByRole('checkbox').count()).toBe(0)
  expect(preparations).toEqual(['session-zip'])
  expect(await picker.ariaSnapshot()).toMatchInlineSnapshot(`
    "- dialog "Share session":
      - heading "Share session" [level=2]
      - radiogroup "Share scope":
        - radio "Entire session" [checked]
        - text: Entire session
        - radio "Select turns"
        - text: Select turns
      - paragraph: Includes subagent sessions, system messages, reasoning, tool inputs and results, images and files. Check for sensitive information before sharing.
      - paragraph: Anyone with the link can read and forward it. The page is available for 7 days. Sharing cannot be revoked and saved copies cannot be recalled.
      - button "Cancel"
      - button "Share entire session""
  `)
  await partial.check()
  const rows = picker.getByRole('checkbox')
  await rows.first().waitFor({ timeout: 10000 })
  expect(await rows.first().isChecked()).toBe(true)
  expect(await picker.ariaSnapshot()).toMatchInlineSnapshot(`
    "- dialog "Share session":
      - heading "Share session" [level=2]
      - radiogroup "Share scope":
        - radio "Entire session"
        - text: Entire session
        - radio "Select turns" [checked]
        - text: Select turns
      - paragraph: Selected turns include images, files, reasoning, tool inputs and results. Check for private paths and other sensitive information.
      - text: 1 of 1 selected
      - button "Select all" [disabled]
      - button "Clear selection"
      - list "Select turns":
        - listitem:
          - 'checkbox "Use the read tool twice in one assistant message: read a.txt and b.txt. Then reply with the single word DONE and stop. DONE" [checked]'
          - text: "Use the read tool twice in one assistant message: read a.txt and b.txt. Then reply with the single word DONE and stop. DONE"
          - button "Expand"
      - paragraph: Anyone with the link can read and forward it. The page is available for 7 days. Sharing cannot be revoked and saved copies cannot be recalled.
      - button "Cancel"
      - button "Share selected""
  `)
  await rows.first().uncheck()
  await full.check()
  expect(await rows.count()).toBe(0)
  await partial.check()
  expect(await rows.first().isChecked()).toBe(false)
  expect(await selected.isDisabled()).toBe(true)
  expect(preparations).toEqual(['session-zip', 'session-turns'])
  await cancel.click()
  await trigger.click()
  await picker.waitFor()
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'hidden' })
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
  await confirm.click()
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
  await partial.check()
  await rows.first().waitFor()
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
  await selected.click()
  await page.getByText('The session or account changed. Start again.').waitFor({ timeout: 5000 })
  await close.click()
  await trigger.click()
  await partial.check()
  await rows.first().waitFor()
  expect(await rows.count()).toBe(2)
  expect(await rows.first().isChecked()).toBe(true)
  expect(await rows.last().isChecked()).toBe(false)
  await picker.getByRole('button', { name: 'Select all' }).click()
  expect(await rows.last().isChecked()).toBe(true)
  await picker.getByRole('button', { name: 'Clear selection' }).click()
  expect(await selected.isDisabled()).toBe(true)
  await rows.first().check()
  await page.setViewportSize({ width: 390, height: 780 })
  await picker.getByRole('button', { name: 'Expand' }).first().click()
  expect(await picker.getByRole('button', { name: 'Collapse' }).count()).toBe(1)
  expect(await rows.first().isChecked()).toBe(true)
  expect(await picker.getByRole('listitem').first().innerText()).toContain('**Second answer**')
  expect(await picker.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth)).toBe(true)
  await selected.click()
  await link.waitFor({ timeout: 30_000 })
  expect((await link.inputValue()) !== first).toBe(true)
  expect(publications).toBe(3)
  const secondSnapshot = await readPublished(await link.inputValue())
  expect(secondSnapshot).not.toMatch(/DONE|a\.txt|reasoning|tool\/|share-session-e2e/u)
  expect(secondSnapshot).toContain('Second question')
  expect(secondSnapshot).toContain('Second answer')
  expect(await readPublished(first)).toEqual(firstSnapshot)
  await viewer.goto(await link.inputValue())
  await viewer.getByText('Second answer', { exact: true }).waitFor({ timeout: 15000 })
  expect(await viewer.getByText('DONE', { exact: true }).count()).toBe(0)
  await viewer.goto(first)
  await viewer.getByText('DONE', { exact: true }).waitFor({ timeout: 15000 })
  expect(await viewer.getByText('Second answer', { exact: true }).count()).toBe(0)
  await close.click()

  // Selecting the earlier turn keeps its tool process and recorded reasoning.
  await trigger.click()
  await partial.check()
  await rows.last().waitFor()
  await picker.getByRole('button', { name: 'Clear selection' }).click()
  await rows.last().check()
  await selected.click()
  const earlierLink = await link.inputValue({ timeout: 30000 })
  const earlier = await readPublished(earlierLink)
  expect(earlier).toContain('Both files have been read')
  expect(earlier).toContain('tool/call')
  expect(earlier).not.toContain('Second question')
  await viewer.goto(earlierLink)
  await viewer.getByText('DONE', { exact: true }).waitFor({ timeout: 15000 })
  await viewer.locator('[data-turn-process]').first().click()
  await viewer.getByRole('button', { name: '已读取文件' }).first().click()
  expect(await viewer.locator('[data-tool="read"]').count()).toBeGreaterThan(0)
  await viewer.getByRole('button', { name: '轨迹', exact: true }).click()
  await viewer.locator('[data-trajectory-scroll]').getByText('a.txt', { exact: false }).first().waitFor()
  await viewer.close()
  await close.click()
  await page.setViewportSize({ width: 1280, height: 800 })
})

it('keeps the other share scope available when preparation fails', async () => {
  const picker = page.getByRole('dialog', { name: 'Share session' })
  const route = '**/session-share/prepare'
  await page.route(route, request => request.abort(), { times: 1 })
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await picker.getByRole('alert').waitFor({ timeout: 5000 })
  expect(await picker.getByRole('button', { name: 'Share entire session' }).isDisabled()).toBe(true)
  await picker.getByRole('radio', { name: 'Select turns' }).check()
  await picker.getByRole('checkbox').first().waitFor({ timeout: 5000 })
  expect(await picker.getByRole('button', { name: 'Share selected' }).isEnabled()).toBe(true)
  await picker.getByRole('button', { name: 'Cancel' }).click()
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
  expect((await post('prepare', { sessionId }, 'session-selection')).status).toBe(403)
  expect((await post('prepare', { sessionId, directory: '/tmp' })).status).toBe(400)
  const prepare = async (format: string) => {
    const result: unknown = await (await post('prepare', { sessionId }, format)).json()
    if (!result || typeof result !== 'object' || !('ticket' in result) || typeof result.ticket !== 'string') {
      throw new Error('Missing confirmation')
    }
    return result.ticket
  }
  for (const selection of [undefined, [], [999999], [0, 0], 'all', 'full', null]) {
    const ticket = await prepare('session-turns')
    const denied = await post('publish', { sessionId, ticket, selection }, 'session-turns')
    expect(await denied.json()).toEqual({ code: 'invalid' })
  }
  const incompatible = await prepare('session-turns')
  expect(await (await post('publish', { sessionId, ticket: incompatible })).json()).toEqual({ code: 'invalid' })
  const ticket = await prepare('session-zip')
  const wrong = await post('publish', { sessionId: 'other', ticket })
  expect(await wrong.json()).toEqual({ code: 'changed' })
  const replay = await post('publish', { sessionId, ticket })
  expect(await replay.json()).toEqual({ code: 'expired' })
})

it('checks credentials only in the published scope, even when all turns are selected', async () => {
  const session = scaffold.ctx.sessions.get(SessionId('share-session-e2e'))
  if (!session) throw new Error('Expected the selected session to be active')
  session.append('session/title', { title: 'sk-' + 'x'.repeat(32), messageSeqs: [], source: { kind: 'user' } })
  const trigger = page.getByRole('button', { name: 'Share', exact: true })
  await trigger.click()
  await page.getByRole('radio', { name: 'Select turns' }).check()
  await page.getByRole('button', { name: 'Select all', exact: true }).click()
  await page.getByRole('button', { name: 'Share selected' }).click()
  const link = page.getByRole('textbox', { name: 'Copy the share link' })
  const log = await readPublished(await link.inputValue({ timeout: 10000 }))
  expect(log).toContain('DONE')
  expect(log).toContain('Second question')
  expect(log.indexOf('DONE')).toBeLessThan(log.indexOf('Second question'))
  expect(log).not.toMatch(/session\/title|sk-/u)
  expect(log).toContain('tool/call')
  expect(log).toContain('Both files have been read')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await trigger.click()
  await page.getByRole('button', { name: 'Share entire session' }).click()
  await page.getByText('Check the session logs and attachments for credentials before sharing.').waitFor({ timeout: 6500 })
  expect(await page.getByRole('textbox', { name: 'Copy the share link' }).count()).toBe(0)
  await page.getByRole('button', { name: 'Close', exact: true }).click()
})

it('includes only attachments referenced by selected turns and renders the original attachment cards', async () => {
  const session = scaffold.ctx.sessions.get(SessionId('share-session-e2e'))
  if (!session) throw new Error('Expected the selected session to be active')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC', 'base64')
  const image = await scaffold.ctx.attachments.saveImage({ data: png, mediaType: 'image/png' })
  const file = await scaffold.ctx.attachments.saveFile({ data: Buffer.from('selected file bytes'), name: 'selected-report.txt' })
  const excludedFile = await scaffold.ctx.attachments.saveFile({ data: Buffer.from('private file bytes'), name: 'private-report.txt' })

  session.append('turn/start', { turn: 3 })
  session.append('step/start', { turn: 3, step: 1 })
  session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'image', attachment: image }, { type: 'file', attachment: file }],
  }), { surfaceOp: 'append' })
  session.append('assistant/message', {
    turn: 3, step: 1, stream: [],
    message: createMessage({ role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture' },
      content: [{ type: 'text', text: 'Selected attachment response' }] }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 3, step: 1 })
  session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })

  session.append('turn/start', { turn: 4 })
  session.append('step/start', { turn: 4, step: 1 })
  session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: 'Private attachment turn' }, { type: 'file', attachment: excludedFile }],
  }), { surfaceOp: 'append' })
  session.append('assistant/message', {
    turn: 4, step: 1, stream: [],
    message: createMessage({ role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture' },
      content: [{ type: 'text', text: 'Private attachment response' }] }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 4, step: 1 })
  session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })

  const picker = page.getByRole('dialog', { name: 'Share session' })
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await picker.getByRole('radio', { name: 'Select turns' }).check()
  const rows = picker.getByRole('checkbox')
  await expect.poll(() => rows.count()).toBe(4)
  await picker.getByRole('button', { name: 'Clear selection' }).click()
  const mediaRow = picker.getByRole('checkbox', { name: /Selected attachment response.*Images.*Files/u })
  await mediaRow.check()
  await picker.getByRole('button', { name: 'Share selected' }).click()
  const link = page.getByRole('textbox', { name: 'Copy the share link' })
  const url = await link.inputValue({ timeout: 30000 })
  const files = await readPublishedFiles(url)
  const log = files['session.v4.jsonl']
  if (!log) throw new Error('Missing root session log')
  expect(strFromU8(log)).toContain('selected-report.txt')
  expect(strFromU8(log)).not.toContain('private-report.txt')
  expect(Object.keys(files).some(name => name.startsWith('media/') && name.includes(image.attachmentId))).toBe(true)
  const selectedName = Object.keys(files).find(name => name.endsWith('/selected-report.txt'))
  const selectedBytes = selectedName && files[selectedName]
  if (!selectedBytes) throw new Error('Missing selected file')
  expect(strFromU8(selectedBytes)).toBe('selected file bytes')
  expect(Object.keys(files).some(name => name.includes('private-report.txt'))).toBe(false)
  const viewer = await browser.newPage()
  try {
    await viewer.goto(url)
    await viewer.getByText('Selected attachment response', { exact: true }).waitFor({ timeout: 15000 })
    await viewer.getByText('selected-report.txt', { exact: true }).waitFor()
    const preview = viewer.locator('[data-message-attachments] img')
    await preview.first().waitFor()
    await expect.poll(() => preview.first().evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true)
    expect(await viewer.getByText('Private attachment turn', { exact: true }).count()).toBe(0)
  } finally { await viewer.close() }
  await page.getByRole('button', { name: 'Close', exact: true }).click()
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
