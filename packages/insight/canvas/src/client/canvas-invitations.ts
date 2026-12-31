import { InvitationError, previewInvitation, type InvitationLink, type InvitationPreview } from './canvas-invitation-api.ts'
import { canvasAddress, type CanvasId } from '../shared/protocol.ts'

const origins = new Map<string, InvitationLink['environment']>([
  ['dynsight.insight-aigc.com', 'production'],
  ['www.dynsight.net', 'production'],
  ['www-test.dynsight.net', 'test'],
  ['dynsight-test.insight-aigc.com', 'test'],
])

/** Match invitation hosts exactly and bind the token to the host's service environment.
 * @param value - Pasted URL or chat link.
 * @returns A bound token, null for a malformed invitation, or undefined for an unrelated URL.
 */
export function canvasInvitationLink(value: string): InvitationLink | null | undefined {
  const text = value.trim()
  const address = /^[A-Za-z][A-Za-z\d+.-]*:(?!\d+(?:[/?#]|$))/u.test(text) ? text : 'https://' + text
  let url: URL
  try { url = new URL(address) }
  catch { return undefined }
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      (url.pathname !== '/canvas-invite' && url.pathname !== '/canvas-invite/')) return undefined
  const environment = origins.get(url.hostname)
  if (!environment) return undefined
  if (url.search) return null
  const token = /^#token=([a-zA-Z0-9_.-]{1,256})$/u.exec(url.hash)?.[1]
  return token ? { environment, token } : null
}

type Failure = InvitationError['code'] | 'openFailed' | 'referenceFailed'
type Details = Pick<InvitationPreview, 'canvasName' | 'inviterDisplayName' | 'relationship' | 'quotaReady' | 'expiresAt' | 'permission' | 'canExecute' | 'canBackup'>
type State = { phase: 'reading' } | { phase: 'error'; reason: Failure } |
  { phase: 'ready' | 'accept' | 'decline'; details: Details }
interface Pending {
  session: string
  link: InvitationLink | null
  controller: AbortController
  preview?: InvitationPreview
}

/** Only the confirmed canvas ID may enter the draft and local canvas address.
 * @param options - Visible conversation, local sidebar and draft quote writer.
 * @returns A dialog store and handlers for invitation links in chat.
 */
export function createCanvasInvitations(options: {
  session(): string | undefined
  open(address: string): void
  reference(id: CanvasId): boolean
  preview?: typeof previewInvitation
}) {
  const listeners = new Set<() => void>()
  let pending: Pending | undefined
  let state: State | undefined
  const publish = (next: State | undefined) => {
    state = next
    for (const notify of listeners) notify()
  }
  const close = () => {
    pending?.controller.abort()
    pending = undefined
    publish(undefined)
  }
  const active = (entry: Pending) => pending === entry && options.session() === entry.session
  const failed = (entry: Pending, error: unknown) => {
    if (active(entry)) publish({ phase: 'error', reason: error instanceof InvitationError ? error.code : 'unavailable' })
  }
  const read = async (entry: Pending) => {
    if (!entry.link) { publish({ phase: 'error', reason: 'invalid' }); return }
    publish({ phase: 'reading' })
    try {
      const preview = await (options.preview ?? previewInvitation)(entry.link, entry.controller.signal)
      if (!active(entry)) return
      entry.preview = preview
      const { canvasName, inviterDisplayName, relationship, quotaReady, expiresAt, permission, canExecute, canBackup } = preview
      publish({ phase: 'ready', details: { canvasName, inviterDisplayName, relationship, quotaReady, expiresAt, permission, canExecute, canBackup } })
    } catch (error) { failed(entry, error) }
  }
  const begin = (session: string, link: InvitationLink | null) => {
    if (session !== options.session() || state?.phase === 'accept' || state?.phase === 'decline') return
    pending?.controller.abort()
    pending = { session, link, controller: new AbortController() }
    void read(pending)
  }
  const route = (session: string, address: string): boolean => {
    const link = canvasInvitationLink(address)
    if (link === undefined) return false
    if (pending?.session !== session || pending.link?.token !== link?.token || pending.link?.environment !== link?.environment)
      begin(session, link)
    return true
  }
  const respond = async (choice: 'accept' | 'decline') => {
    const entry = pending
    if (!entry?.preview || !active(entry) || state?.phase !== 'ready') return
    if (choice === 'decline' && entry.preview.relationship !== 'PENDING') return
    publish({ phase: choice, details: state.details })
    try {
      if (choice === 'decline') {
        await entry.preview.decline(entry.controller.signal)
      } else {
        const id = await entry.preview.accept(entry.controller.signal)
        if (!active(entry)) return
        try { options.open(canvasAddress(id)) }
        catch {
          if (active(entry)) publish({ phase: 'error', reason: 'openFailed' })
          return
        }
        if (!active(entry)) return
        let inserted: boolean
        try { inserted = options.reference(id) }
        catch { inserted = false }
        if (!inserted) {
          if (active(entry)) publish({ phase: 'error', reason: 'referenceFailed' })
          return
        }
      }
      if (active(entry)) close()
    } catch (error) { failed(entry, error) }
  }
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    route, respond, close,
    retry() {
      if (state?.phase === 'error' && pending && active(pending)) begin(pending.session, pending.link)
    },
    sessionChanged() { if (pending && !active(pending)) close() },
  }
}

export type CanvasInvitations = ReturnType<typeof createCanvasInvitations>
