import { canvasInvitationLink, type CanvasInvitations } from './canvas-invitations.ts'

type Route = CanvasInvitations['route']

/** Split an invitation out of a copied message before Lexical persists any draft.
 * @param text - Plain text on the clipboard.
 * @returns The invitation and ordinary text, if a trusted invitation is present.
 */
export function splitInvitationPaste(text: string) {
  const trimmed = text.trim()
  if (canvasInvitationLink(trimmed)) return { address: trimmed, remaining: '' }
  let address: string | undefined
  const remaining = text.replace(/https:\/\/[^\s\p{Script=Han}<>"'，。！？；：【】（）)\]]+/giu, (value) => {
    if (canvasInvitationLink(value) === undefined) return value
    address ??= value
    return ''
  })
  if (!address && !/\s/u.test(trimmed) && canvasInvitationLink(trimmed) === null) return { address: trimmed, remaining: '' }
  return address ? { address, remaining } : undefined
}

/** Intercept only invitations in the visible Session's composer or rendered messages.
 * @param document - Chat document.
 * @param session - Visible Session getter.
 * @param route - Invitation dialog entry.
 * @returns Listener cleanup.
 */
export function listenForCanvasInvitations(document: Document, session: () => string | undefined, route: Route) {
  const owner = (element: Element) => element.closest('[data-conversation-session]')?.getAttribute('data-conversation-session')
  const paste = (event: ClipboardEvent) => {
    if (event.defaultPrevented || !(event.target instanceof Element) || !event.clipboardData) return
    const input = event.target.closest('[data-composer-input][contenteditable="true"]')
    const id = input && owner(input)
    if (!id || id !== session()) return
    const invitation = splitInvitationPaste(event.clipboardData.getData('text/plain'))
    if (!invitation) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (invitation.remaining.trim() || event.clipboardData.files.length) {
      const data = new DataTransfer()
      data.setData('text/plain', invitation.remaining)
      for (const file of event.clipboardData.files) data.items.add(file)
      event.target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }
    route(id, invitation.address)
  }
  const click = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
      !(event.target instanceof Element)) return
    const link = event.target.closest('a[href]')
    const id = link && owner(link)
    if (!link || !id || id !== session() || !route(id, link.getAttribute('href') ?? '')) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  document.addEventListener('paste', paste, true)
  document.addEventListener('click', click, true)
  return () => {
    document.removeEventListener('paste', paste, true)
    document.removeEventListener('click', click, true)
  }
}
