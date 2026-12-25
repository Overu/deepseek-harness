/** Per-request credentials and service routing for the shared Insight transport. */
import { describe, expect, it, vi } from 'vitest'
import { InsightHttpClient, InsightRequestNotSentError } from '../src/shared/http-client.ts'

const baseUrl = 'https://service.example.test/insight/'

describe('InsightHttpClient', () => {
  it('keeps the service prefix, refreshes credentials and isolates request overrides', async () => {
    const getAccessToken = vi.fn().mockResolvedValueOnce('first').mockResolvedValueOnce('second')
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response())
    const http = new InsightHttpClient({ baseUrl, getAccessToken, transport })
    const headers = new Headers({
      Token: 'forged', Authorization: 'forged', 'X-API-KEY': 'forged', 'x-insight-biz-line': 'forged', traceid: 'one',
    })
    await http.request('/list?page=2', { headers, redirect: 'follow' })
    await http.request('/list')
    expect(transport.mock.calls[0]).toEqual(['https://service.example.test/insight/list?page=2', {
      redirect: 'error', headers: { token: 'first', traceid: 'one' },
    }])
    expect(transport.mock.calls[1]?.[1]?.headers).toEqual({ token: 'second' })
    expect(headers.get('token')).toBe('forged')
  })

  it('omits the business line on user-center and upload requests', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response())
    const http = new InsightHttpClient({ baseUrl: 'https://service.example.test', getAccessToken: () => 'current', transport })
    await http.request('/user-server/getUserDetail', { headers: { 'X-Insight-Biz-Line': 'other' } })
    await http.request('/game-ai-editor-center/upload/sts/token')
    expect(transport.mock.calls[0]?.[1]?.headers).toEqual({ token: 'current' })
    expect(transport.mock.calls[1]?.[1]?.headers).toEqual({ token: 'current' })
  })

  it('lets a service replace token authentication without forwarding a business line', async () => {
    const http = new InsightHttpClient({
      baseUrl, getAccessToken: () => 'current',
      prepareHeaders(headers, token) {
        headers.delete('token')
        headers.set('authorization', `Bearer ${token}`)
        headers.set('X-insight-Biz-Line', 'other')
      },
    })
    expect(await http.headers()).toEqual({ authorization: 'Bearer current' })
  })

  it('does not dispatch when the service fails to prepare authentication', async () => {
    const transport = vi.fn<typeof fetch>()
    const cause = new Error('account unavailable')
    const http = new InsightHttpClient({
      baseUrl, transport, getAccessToken: () => 'current',
      prepareHeaders: async () => { throw cause },
    })
    await expect(http.request('/submit', { method: 'POST' })).rejects.toMatchObject({
      code: 'INSIGHT_REQUEST_NOT_SENT', cause,
    })
    expect(transport).not.toHaveBeenCalled()
  })

  it('uses only HTTPS service bases without embedded credentials, queries or fragments', () => {
    for (const baseUrl of ['http://api.example', 'https://user@api.example', 'https://api.example/?a', 'https://api.example/#a']) {
      expect(() => new InsightHttpClient({ baseUrl, getAccessToken: () => 'unused' })).toThrow('Invalid Insight service URL')
    }
  })

  it('rejects paths outside the service before acquiring credentials', async () => {
    const getAccessToken = vi.fn(async () => 'current')
    const transport = vi.fn<typeof fetch>()
    const http = new InsightHttpClient({ baseUrl, getAccessToken, transport })
    for (const path of ['https://other.example/path', '//other.example', '/..%2f/../..', '/../outside', '/%2e%2e/outside']) {
      await expect(http.request(path)).rejects.toBeInstanceOf(InsightRequestNotSentError)
    }
    expect(getAccessToken).not.toHaveBeenCalled()
    expect(transport).not.toHaveBeenCalled()
  })

  it('stops before dispatch when credentials are missing or lookup is cancelled', async () => {
    const transport = vi.fn<typeof fetch>()
    const controller = new AbortController()
    const http = new InsightHttpClient({ baseUrl, transport, getAccessToken: () => undefined })
    await expect(http.request('/private')).rejects.toBeInstanceOf(InsightRequestNotSentError)
    const reason = new Error('cancelled')
    const cancelled = new InsightHttpClient({
      baseUrl, transport, getAccessToken: async () => { controller.abort(reason); return 'unused' },
    })
    await expect(cancelled.request('/private', { signal: controller.signal })).rejects.toMatchObject({
      code: 'INSIGHT_REQUEST_NOT_SENT', cause: reason,
    })
    expect(transport).not.toHaveBeenCalled()
  })
})
