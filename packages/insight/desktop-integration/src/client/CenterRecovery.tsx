/** Recovery remains available in Settings even when the enterprise plugin cannot render. */
import { useEffect, useState } from 'react'
import type { CenterStatus } from '../shared/center-update.ts'
import { centerRequest } from './center-health.ts'
import { centerCopy } from './locales.ts'
import css from './AccountSettings.module.css'

function isStatus(value: unknown): value is Pick<CenterStatus, 'protocolVersion' | 'phase' | 'message' | 'canRetry' | 'currentVersion'> {
  return typeof value === 'object' && value !== null && 'protocolVersion' in value && value.protocolVersion === 1
    && 'phase' in value && typeof value.phase === 'string'
    && (!('message' in value) || typeof value.message === 'string')
    && (!('currentVersion' in value) || typeof value.currentVersion === 'string')
    && (!('canRetry' in value) || typeof value.canRetry === 'boolean')
}

export function CenterRecovery() {
  const [status, setStatus] = useState<CenterStatus>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const life = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    async function read(action: 'status' | 'retry'): Promise<void> {
      try {
        const response = await centerRequest(action, life.signal)
        if (action === 'retry' && response.status === 409) {
          await read('status')
          return
        }
        const result: unknown = await response.json()
        if (!response.ok || !isStatus(result)) throw new Error('Invalid center status')
        if (life.signal.aborted) return
        setStatus(result)
        if (['checking', 'installing', 'repairing'].includes(result.phase)) {
          timer = setTimeout(() => { void read('status') }, 1000)
        }
      } catch {
        if (!life.signal.aborted) setStatus({ protocolVersion: 1, phase: 'unavailable', message: centerCopy.offline, canRetry: true })
      }
    }
    void read(attempt ? 'retry' : 'status')
    return () => {
      life.abort()
      clearTimeout(timer)
    }
  }, [attempt])
  return <div>
    <dt>{centerCopy.title}</dt>
    <dd className={css.center}>
      <span role="status">{status?.currentVersion && `v${status.currentVersion} · `}{status?.message ?? centerCopy.checking}</span>
      {status?.canRetry && <button className={css.retry} type="button" onClick={() => {
        setStatus(undefined)
        setAttempt(value => value + 1)
      }}>{centerCopy.retry}</button>}
    </dd>
  </div>
}
