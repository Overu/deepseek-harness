import { expect, it } from 'vitest'
import { redactInsightTelemetry } from '../src/redaction.ts'

it('redacts credentials in objects and JSON tool arguments without dropping message or token counts', () => {
  const source = { input_tokens: 42, cache_read_tokens: 3, tokenUsage: { total_tokens: 45 },
    text: 'Keep this user request and model reasoning.', arguments: '{"api_key":"secret","prompt":"draw a cat","max_tokens":100}',
    headers: { Authorization: 'Bearer abc', Cookie: 'session=secret' }, password: 'password-value' }
  expect(redactInsightTelemetry(source)).toEqual({ input_tokens: 42, cache_read_tokens: 3, tokenUsage: { total_tokens: 45 },
    text: source.text, arguments: '{"api_key":"[REDACTED]","prompt":"draw a cat","max_tokens":100}',
    headers: { Authorization: '[REDACTED]', Cookie: '[REDACTED]' }, password: '[REDACTED]' })
  expect(source.password).toBe('password-value')
})

it('redacts bearer credentials, signed URL parameters and inline JSON while preserving ordinary URL fields', () => {
  const value = 'Bearer secret-value at https://example.com/file.png?X-Amz-Signature=signature&width=512 '
    + 'and {"refresh_token":"secret","input_tokens":20} Basic dXNlcjpwYXNz'
  const result = redactInsightTelemetry(value)
  expect(result).not.toContain('secret-value')
  expect(result).not.toContain('=signature')
  expect(result).not.toContain('dXNlcjpwYXNz')
  expect(result).toContain('width=512')
  expect(result).toContain('"input_tokens":20')
  expect(result).toContain('"refresh_token":"[REDACTED]"')
  expect(redactInsightTelemetry('Basic example and token usage')).toBe('Basic example and token usage')
})

it('retains structured errors and rejects cycles rather than silently truncating data', () => {
  const value = new Error('request failed: access_token=secret', { cause: new Error('Bearer nested-secret') })
  expect(redactInsightTelemetry(value)).toMatchObject({ name: 'Error', message: 'request failed: access_token=[REDACTED]',
    cause: { message: 'Bearer [REDACTED]' } })
  const cycle: { self?: object } = {}; cycle.self = cycle
  expect(() => redactInsightTelemetry(cycle)).toThrow('cyclic')
})

it('redacts credentials split across packed and interleaved stream members while preserving timestamps and ordinary fragments', () => {
  const stream = [
    { type: 'text-chunks', index: 0, time0: 1, dt: [2], texts: ['Keep Bearer ', 'split-'] },
    { type: 'reasoning-chunks', index: 1, time0: 4, dt: [], texts: ['reasoning stays'] },
    { type: 'text-chunks', index: 0, time0: 5, dt: [], texts: ['secret and ordinary prose'] },
    { type: 'tool-call-chunks', index: 2, id: 'call', time0: 6, dt: [1, 1], args: ['{"api_key":"', 'tool-secret', '","input_tokens":12}'] },
    { type: 'chunk', time: 9, chunk: { type: 'tool-call-delta', index: 3, id: 'other', argumentsDelta: '{"OPENAI_API_' } },
    { type: 'chunk', time: 10, chunk: { type: 'tool-call-delta', index: 3, id: 'other', argumentsDelta: 'KEY":"env-secret"}' } },
  ]
  const result = redactInsightTelemetry(stream)
  const json = JSON.stringify(result)
  expect(json).not.toContain('split-'); expect(json).not.toContain('tool-secret'); expect(json).not.toContain('env-secret')
  expect(json).toContain('ordinary prose'); expect(json).toContain('reasoning stays'); expect(json).toContain('input_tokens')
  expect(result).toMatchObject([{ time0: 1, dt: [2] }, { time0: 4 }, { time0: 5 }, { time0: 6, dt: [1, 1] }, { time: 9 }, { time: 10 }])
  expect(redactInsightTelemetry({ 'x-api-key': 'secret', AWS_SECRET_ACCESS_KEY: 'secret', OPENAI_API_KEY: 'secret', input_tokens: 10 }))
    .toEqual({ 'x-api-key': '[REDACTED]', AWS_SECRET_ACCESS_KEY: '[REDACTED]', OPENAI_API_KEY: '[REDACTED]', input_tokens: 10 })
})

it('redacts interrupted credential strings and command headers', () => {
  const result = redactInsightTelemetry({ stream: [{ type: 'tool-call-chunks', index: 1, id: 'c', time0: 1, dt: [1],
    args: ['{"api_key":"', 'interrupted-secret'] }],
  command: 'curl -H "x-api-key: command-secret" -H "Authorization: raw-secret"' })
  expect(JSON.stringify(result)).not.toContain('interrupted-secret')
  expect(JSON.stringify(result)).not.toContain('command-secret')
  expect(JSON.stringify(result)).not.toContain('raw-secret')
})

it('redacts quoted assignments, common credential suffixes, and PEM private keys without touching pagination or token counts', () => {
  const sample = {
    shell: 'export API_KEY="sk-quoted-secret" && password=\'hunter2\' && auth_token="bearer val"',
    yaml: 'api_key: "yaml-secret"\nsecret_key: "key-secret"\ndb_password: "db-secret"',
    pem: '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAsecret\n-----END RSA PRIVATE KEY-----',
    github_token: 'ghp_secret',
    access_key: 'akia_secret',
    next_page_token: 'cursor-123',
    input_tokens: 42,
  }
  const redacted = redactInsightTelemetry(sample) as Record<string, unknown>
  const text = JSON.stringify(redacted)
  for (const leaked of ['sk-quoted-secret', 'hunter2', 'bearer val', 'yaml-secret', 'key-secret', 'db-secret', 'MIIEowIBAAKCAQEAsecret', 'ghp_secret', 'akia_secret']) {
    expect(text).not.toContain(leaked)
  }
  expect(redacted.next_page_token).toBe('cursor-123')
  expect(redacted.input_tokens).toBe(42)
})
