import { describe, expect, it, vi } from 'vitest'
import { InsightHostCredentialChannel } from '../src/desktop/host-credential-channel.ts'

const requestId = 'c254ab28-97c9-4382-95e6-000000000000'
const request = { kind: 'insight-account-request', requestId, operation: 'access-token' }

describe('Insight Host credential channel', () => {
  it.each(['cancel', 'dispose', 'stop', 'disconnect'] as const)(
    'does not deliver a credential that resolves after %s', async (event) => {
      const pending = Promise.withResolvers<string>()
      const requestCredential = vi.fn((_signal: AbortSignal) => pending.promise)
      const child = { connected: true, send: vi.fn(() => true) }
      let stopping = false
      const channel = new InsightHostCredentialChannel(requestCredential)
      const receive = channel.attach(child, { stopping: () => stopping })
      expect(receive(request)).toBe(true)
      const signal = requestCredential.mock.calls[0]![0]
      if (event === 'cancel') receive({ kind: 'insight-account-cancel', requestId })
      if (event === 'dispose') channel.dispose()
      if (event === 'stop') stopping = true
      if (event === 'disconnect') child.connected = false
      pending.resolve('old-account-token')
      await pending.promise
      await Promise.resolve()
      expect(child.send).not.toHaveBeenCalled()
      if (event === 'cancel' || event === 'dispose') expect(signal.aborted).toBe(true)
      channel.dispose()
    },
  )
})
