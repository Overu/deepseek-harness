/** Session sharing confirmation and publication controls. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { dictionaries } from './locales.ts'
import './share.css'

const NS = 'insight-session-share'

type ShareKey = keyof typeof dictionaries.en
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'insight-session-share': ShareKey }
}

type Props = { sessionId: string } & PropsLocale<typeof NS>

function errorText(code: string, t: Props['t']): string {
  return t(Object.hasOwn(dictionaries.en, code) ? code as ShareKey : 'failed')
}

type State =
  | { kind: 'idle' }
  | { kind: 'confirm'; ticket: string }
  | { kind: 'working' }
  | { kind: 'result'; url: string; copied: boolean }
  | { kind: 'error'; code: string }

class ShareError extends Error {
  constructor(readonly code: string) { super(code) }
}

async function post(operation: 'prepare' | 'publish', body: object, signal: AbortSignal) {
  const response = await fetch('api/insight/session-share/' + operation, {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { 'content-type': 'application/json', 'x-insight-share': 'session-zip' },
    body: JSON.stringify(body),
    signal,
  })
  const value: unknown = await response.json()
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ShareError('failed')
  if (!response.ok) throw new ShareError('code' in value && typeof value.code === 'string' ? value.code : 'failed')
  return value
}

async function copyLink(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url)
    return true
  } catch {
    return false
  }
}

function ShareLink({ url, copied, t }: { url: string; copied: boolean; t: Props['t'] }) {
  const input = useRef<HTMLInputElement>(null)
  const [status, setStatus] = useState<'copied' | 'manual' | 'copyFailed'>(copied ? 'copied' : 'manual')
  const [showCopied, setShowCopied] = useState(false)
  useEffect(() => {
    if (!showCopied) return
    const timeout = setTimeout(() => { setShowCopied(false) }, 1500)
    return () => { clearTimeout(timeout) }
  }, [showCopied])

  const copy = async () => {
    const success = await copyLink(url)
    setStatus(success ? 'copied' : 'copyFailed')
    setShowCopied(success)
    if (!success) input.current?.select()
  }

  return (
    <>
      <p role="status">{t(status)}</p>
      <div className="session-share-link">
        <input ref={input} readOnly value={url} aria-label={t('manual')} onFocus={(event) => { event.currentTarget.select() }} />
        <button type="button" onClick={() => { void copy() }}>{showCopied ? t('copyDone') : t('copy')}</button>
      </div>
    </>
  )
}

function ShareButton(props: Props) {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void fetch('api/insight/session-share/status', { credentials: 'same-origin', signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then((data: unknown) => {
        if (!controller.signal.aborted) setEnabled(typeof data === 'object' && data !== null && 'enabled' in data && data.enabled === true)
      })
      .catch(() => { if (!controller.signal.aborted) setEnabled(false) })
    return () => { controller.abort() }
  }, [])
  return enabled ? <ShareAction key={props.sessionId} {...props} /> : null
}

function ShareAction({ sessionId, t }: Props) {
  const [state, setState] = useState<State>({ kind: 'idle' })
  const active = useRef<AbortController | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => () => {
    active.current?.abort()
    active.current = null
  }, [])
  useLayoutEffect(() => {
    if (state.kind === 'idle') dialog.current?.close()
    else if (!dialog.current?.open) dialog.current?.showModal()
  }, [state.kind])

  const stop = () => { setState({ kind: 'idle' }) }
  const share = async (ticket?: string) => {
    if (active.current) return
    const request = new AbortController()
    active.current = request
    try {
      if (ticket === undefined) {
        const result = await post('prepare', { sessionId }, request.signal)
        if (!('ticket' in result) || typeof result.ticket !== 'string') throw new ShareError('invalid')
        if (!request.signal.aborted) setState({ kind: 'confirm', ticket: result.ticket })
        return
      }
      setState({ kind: 'working' })
      const result = await post('publish', { sessionId, ticket }, request.signal)
      if (request.signal.aborted) return
      if (!('url' in result) || typeof result.url !== 'string') throw new ShareError('unverified')
      const copied = await copyLink(result.url)
      if (active.current === request) setState({ kind: 'result', url: result.url, copied })
    } catch (error) {
      if (!request.signal.aborted) setState({ kind: 'error', code: error instanceof ShareError ? error.code : 'failed' })
    } finally {
      active.current = null
    }
  }
  return (
    <>
      <button type="button" className="session-share-trigger" onClick={() => { void share() }}>
        {t('share')}
      </button>
      <dialog
        ref={dialog}
        className="session-share-dialog"
        onCancel={(event) => { event.preventDefault(); if (state.kind !== 'working') stop() }}
        aria-label={state.kind === 'confirm' ? t('title') : t('share')}
      >
        {state.kind === 'confirm' && (
          <>
            <h2>{t('title')}</h2>
            <p>{t('warning')}</p>
            <p>{t('expiry')}</p>
            <div className="session-share-actions">
              <button type="button" autoFocus onClick={stop}>{t('cancel')}</button>
              <button type="button" onClick={() => { void share(state.ticket) }}>{t('confirm')}</button>
            </div>
          </>
        )}
        {state.kind === 'working' && <p role="status">{t('working')}</p>}
        {state.kind === 'result' && (
          <>
            <ShareLink url={state.url} copied={state.copied} t={t} />
            <div className="session-share-actions"><button type="button" onClick={stop}>{t('close')}</button></div>
          </>
        )}
        {state.kind === 'error' && (
          <>
            <p role="alert">{errorText(state.code, t)}</p>
            <div className="session-share-actions"><button type="button" onClick={stop}>{t('close')}</button></div>
          </>
        )}
      </dialog>
    </>
  )
}

/** Client services required by the session header action. */
export const inject = ['slots', 'locale']
/** Register the share action in the session header.
 * @param ctx - Client context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, dictionaries), 'session-share: locale')
  ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'insight-session-share', locale: NS,
    inject: sessionId => ({ sessionId: String(sessionId) }),
  }, ShareButton)), 'session-share: header')
}
