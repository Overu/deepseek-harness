/** Session sharing confirmation and publication controls. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { Button, IconShareOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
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

type Feature = 'images' | 'files'
type Turn = { seq: number; prompt: string; response: string; features: Feature[] }
type Selection = { ticket: string; turns: Turn[]; selected: ReadonlySet<number> }
type Scope = 'full' | 'partial'
type Options = {
  kind: 'configure'
  scope: Scope
  fullTicket?: string
  selection?: Selection
  error?: string
}

type State =
  | { kind: 'idle' }
  | Options
  | { kind: 'working' }
  | { kind: 'result'; url: string; copied: boolean }
  | { kind: 'error'; code: string }

class ShareError extends Error {
  constructor(readonly code: string) { super(code) }
}

async function post(format: 'session-turns' | 'session-zip', operation: 'prepare' | 'publish', body: object, signal: AbortSignal) {
  const response = await fetch('api/insight/session-share/' + operation, {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { 'content-type': 'application/json', 'x-insight-share': format },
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

function isFeature(value: unknown): value is Feature {
  return value === 'images' || value === 'files'
}

function readTurns(value: unknown): Turn[] {
  if (!Array.isArray(value)) throw new ShareError('invalid')
  let previous = -1
  return value.map((turn: unknown) => {
    if (!turn || typeof turn !== 'object' || !('seq' in turn) || typeof turn.seq !== 'number'
      || !Number.isSafeInteger(turn.seq) || turn.seq <= previous
      || !('prompt' in turn) || typeof turn.prompt !== 'string'
      || !('response' in turn) || typeof turn.response !== 'string'
      || !('features' in turn) || !Array.isArray(turn.features) || !turn.features.every(isFeature)) throw new ShareError('invalid')
    previous = turn.seq
    return { seq: turn.seq, prompt: turn.prompt, response: turn.response, features: turn.features }
  })
}

function preview(text: string): string {
  const value = text.slice(0, 300).replace(/\s+/gu, ' ').trim()
  return text.length > 300 ? value + '…' : value
}

function TurnRow({ turn, checked, toggle, t }: {
  turn: Turn
  checked: boolean
  toggle: (seq: number) => void
  t: Props['t']
}) {
  const [expanded, setExpanded] = useState(false)
  const question = turn.prompt || t('noPrompt')
  const answer = turn.response || t('noAnswer')
  return (
    <li className="session-share-turn" data-selected={checked} data-expanded={expanded}>
      <label>
        <input type="checkbox" checked={checked} onChange={() => { toggle(turn.seq) }} />
        <span className="session-share-turn-preview">
          <span className="session-share-turn-question">{expanded ? question : preview(question)}</span>
          <span className="session-share-turn-answer">{expanded ? answer : preview(answer)}</span>
          {turn.features.length > 0 && (
            <span className="session-share-features">
              {turn.features.map(feature => <span key={feature}>{t(feature)}</span>)}
            </span>
          )}
        </span>
      </label>
      <button type="button" aria-expanded={expanded} onClick={() => { setExpanded(!expanded) }}>
        {expanded ? t('collapse') : t('reviewTurn')}
      </button>
    </li>
  )
}

function TurnList({ selection, update, t }: {
  selection: Selection
  update: (selected: ReadonlySet<number>) => void
  t: Props['t']
}) {
  const { turns, selected } = selection
  const toggle = useCallback((seq: number) => {
    const next = new Set(selected)
    if (next.has(seq)) next.delete(seq)
    else next.add(seq)
    update(next)
  }, [selected, update])
  if (!turns.length) return <p role="status">{t('empty')}</p>
  const count = t('selectedCount').replace('{count}', String(selected.size)).replace('{total}', String(turns.length))
  return (
    <>
      <div className="session-share-selection-tools">
        <span aria-live="polite">{count}</span>
        <button type="button" disabled={selected.size === turns.length}
          onClick={() => { update(new Set(turns.map(turn => turn.seq))) }}>{t('selectAll')}</button>
        <button type="button" disabled={!selected.size} onClick={() => { update(new Set()) }}>{t('clearSelection')}</button>
      </div>
      <ul className="session-share-turns" aria-label={t('partial')}>
        {turns.map(turn => (
          <TurnRow key={turn.seq} turn={turn} t={t} checked={selected.has(turn.seq)} toggle={toggle} />
        ))}
      </ul>
    </>
  )
}

function ShareAction({ sessionId, t }: Props) {
  const [state, setState] = useState<State>({ kind: 'idle' })
  const active = useRef<AbortController | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const scopeName = useId()

  useLayoutEffect(() => () => {
    active.current?.abort()
    active.current = null
  }, [])
  useLayoutEffect(() => {
    if (state.kind === 'idle') dialog.current?.close()
    else if (!dialog.current?.open) dialog.current?.showModal()
  }, [state.kind])

  const stop = () => {
    active.current?.abort()
    active.current = null
    setState({ kind: 'idle' })
  }
  const prepare = useCallback(async (scope: Scope, previous?: Options) => {
    active.current?.abort()
    active.current = null
    const options: Options = { kind: 'configure', scope }
    if (previous?.fullTicket) options.fullTicket = previous.fullTicket
    if (previous?.selection) options.selection = previous.selection
    setState(options)
    if (scope === 'full' ? options.fullTicket : options.selection) return

    const request = new AbortController()
    active.current = request
    try {
      const format = scope === 'full' ? 'session-zip' : 'session-turns'
      const result = await post(format, 'prepare', { sessionId }, request.signal)
      if (request.signal.aborted) return
      if (!('ticket' in result) || typeof result.ticket !== 'string' || !result.ticket) throw new ShareError('invalid')
      if (scope === 'full') {
        setState({ ...options, fullTicket: result.ticket })
        return
      }
      if (!('turns' in result)) throw new ShareError('invalid')
      const turns = readTurns(result.turns).reverse()
      const latest = turns[0]
      const selected = new Set(latest ? [latest.seq] : [])
      setState({ ...options, selection: { ticket: result.ticket, turns, selected } })
    } catch (error) {
      if (!request.signal.aborted) setState({ ...options, error: error instanceof ShareError ? error.code : 'failed' })
    } finally {
      if (active.current === request) active.current = null
    }
  }, [sessionId])
  const openDialog = useCallback(() => { void prepare('full') }, [prepare])
  const share = async (ticket: string, selection: number[] | 'full') => {
    if (active.current) return
    const request = new AbortController()
    active.current = request
    setState({ kind: 'working' })
    try {
      const result = selection === 'full'
        ? await post('session-zip', 'publish', { sessionId, ticket }, request.signal)
        : await post('session-turns', 'publish', { sessionId, ticket, selection }, request.signal)
      if (request.signal.aborted) return
      if (!('url' in result) || typeof result.url !== 'string') throw new ShareError('unverified')
      const copied = await copyLink(result.url)
      if (active.current === request) setState({ kind: 'result', url: result.url, copied })
    } catch (error) {
      if (!request.signal.aborted) setState({ kind: 'error', code: error instanceof ShareError ? error.code : 'failed' })
    } finally {
      if (active.current === request) active.current = null
    }
  }
  const options = state.kind === 'configure' ? state : undefined
  const full = options?.scope === 'full'
  const selection = full ? undefined : options?.selection
  const ticket = full ? options.fullTicket : selection?.ticket
  const updateSelection = useCallback((selected: ReadonlySet<number>) => {
    setState((current) => {
      if (current.kind !== 'configure' || current.scope !== 'partial' || !current.selection) return current
      return { ...current, selection: { ...current.selection, selected } }
    })
  }, [])
  return (
    <>
      <Tooltip label={t('share')} side="bottom" portal>
        <Button size="sm" className="session-share-trigger" icon={<IconShareOutlineRegular />}
          aria-label={t('share')} aria-haspopup="dialog" onClick={openDialog} />
      </Tooltip>
      <dialog
        ref={dialog}
        className="session-share-dialog"
        onCancel={(event) => { event.preventDefault(); if (state.kind !== 'working') stop() }}
        aria-label={options ? t('title') : t('share')}
      >
        {options && (
          <>
            <h2>{t('title')}</h2>
            <div className="session-share-scope" role="radiogroup" aria-label={t('scope')}>
              {(['full', 'partial'] as const).map(scope => (
                <label key={scope}>
                  <input type="radio" name={scopeName} checked={options.scope === scope}
                    onChange={() => { void prepare(scope, options) }} />
                  <span>{t(scope)}</span>
                </label>
              ))}
            </div>
            <p className="session-share-description">{full ? t('warning') : t('selectionWarning')}</p>
            {options.error && (
              <div className="session-share-error">
                <span role="alert">{errorText(options.error, t)}</span>
                <button type="button" onClick={() => { void prepare(options.scope, options) }}>{t('retry')}</button>
              </div>
            )}
            {!ticket && !options.error && <p role="status">{t('loading')}</p>}
            {selection && <TurnList t={t} selection={selection} update={updateSelection} />}
            <p className="session-share-expiry">{t('expiry')}</p>
            <div className="session-share-actions">
              <button type="button" autoFocus onClick={stop}>{t('cancel')}</button>
              <button type="button" disabled={!ticket || (!full && !selection?.selected.size)} onClick={() => {
                if (!ticket) return
                if (full) void share(ticket, 'full')
                else if (selection?.selected.size) void share(ticket, [...selection.selected])
              }}>{full ? t('shareFull') : t('shareSelected')}</button>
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
