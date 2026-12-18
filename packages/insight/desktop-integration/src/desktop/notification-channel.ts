/** Native reminders for one authenticated Insight workspace. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { z } from 'zod'
import type { SessionNotification } from '../shared/notifications.ts'
import { notificationSessionId, workspaceNotifications, type PendingNotification } from './workspace-notifications.ts'

/** Stable COM identity for the installed Insight Windows application. */
export const INSIGHT_TOAST_CLSID = '{92B81E39-B586-4CCE-B4C8-715AAEABE291}'

const line = z.string().trim().min(1).refine(text => !/\p{Cc}|\p{Zl}|\p{Zp}/u.test(text))
const notification = z.strictObject({
  kind: z.literal('insight-notification'), sessionId: notificationSessionId,
  title: line.max(128), body: line.max(512),
})

interface Reminder {
  once(event: 'failed' | 'close' | 'click', listener: () => void): void
  show(): void
  close(): void
}

interface Desktop {
  active(): boolean
  focused(): boolean
  create(options: { title: string; body: string }): Reminder | undefined
  focus(): void
  activate(id: SessionId): void
}

/** Holds live native objects until dismissal, replacement, or Host teardown. */
export class InsightNotificationChannel {
  private readonly transient = new Map<SessionId, Reminder>()
  private readonly managed = new Map<SessionId, Reminder>()
  private reminders = new Map<SessionId, PendingNotification>()
  private current: SessionId | null = null
  private ready = false
  private pendingActivation: SessionId | undefined
  private connected: (() => boolean) | undefined

  /** @param desktop - Native operations restricted to the authenticated primary window. */
  constructor(private readonly desktop: Desktop) {}

  /**
   * Accept session notifications only from the current Host and invalidate older receivers.
   * @param child - The connected Desktop Host.
   * @param host - Current shutdown state.
   * @returns A receiver that claims only Insight notifications, including malformed ones.
   */
  attach(child: { readonly connected: boolean }, host: { stopping(): boolean }): (message: unknown) => boolean {
    this.reset()
    const connected = () => child.connected && !host.stopping()
    this.connected = connected
    return (message) => {
      if (typeof message !== 'object' || message === null || !('kind' in message) || message.kind !== 'insight-notification') return false
      if (this.connected !== connected || !this.active()) return true
      const result = notification.safeParse(message)
      if (result.success) this.show(this.transient, result.data)
      else console.warn('Insight ignored a malformed session notification')
      return true
    }
  }

  /**
   * Reconcile the pending reminder for each session after a workspace update.
   * @param input - IPC payload from the owned main frame.
   */
  update(input: unknown): void {
    if (input === null) {
      this.navigating()
      return
    }
    const { current, pending } = workspaceNotifications(input)
    if (!this.active()) return
    this.current = current
    this.ready = true
    this.focused()
    for (const id of this.reminders.keys()) {
      if (!pending.has(id)) this.close(this.managed, id)
    }
    for (const [id, request] of pending) {
      if (this.reminders.get(id)?.key !== request.key) this.show(this.managed, request)
    }
    this.reminders = pending
    if (this.pendingActivation !== undefined) this.navigate(this.pendingActivation)
  }

  /** A replacement document must register its activation listener before receiving clicks. */
  navigating(): void {
    this.ready = false
    this.current = null
  }

  /** Clear only reminders for the session visible in the focused window. */
  focused(): void {
    if (this.current === null || !this.desktop.focused()) return
    this.close(this.transient, this.current)
    this.close(this.managed, this.current)
  }

  /** Discard all reminders and pending navigation before changing Host or account. */
  reset(): void {
    this.connected = undefined
    this.pendingActivation = undefined
    this.navigating()
    this.reminders.clear()
    for (const group of [this.transient, this.managed]) {
      for (const id of group.keys()) this.close(group, id)
    }
  }

  private active(): boolean {
    return this.connected?.() === true && this.desktop.active()
  }

  private navigate(id: SessionId): void {
    this.pendingActivation = this.ready ? undefined : id
    if (this.ready) this.desktop.activate(id)
  }

  private show(group: Map<SessionId, Reminder>, { sessionId: id, title, body }: SessionNotification): void {
    this.close(this.transient, id)
    this.close(this.managed, id)
    if (id === this.current && this.desktop.focused()) return
    try {
      const notice = this.desktop.create({ title, body })
      if (notice === undefined) return
      group.set(id, notice)
      const forget = (): void => {
        if (group.get(id) === notice) group.delete(id)
      }
      notice.once('close', forget)
      notice.once('failed', () => {
        forget()
        console.warn('Insight could not show a desktop notification')
      })
      notice.once('click', () => {
        if (group.get(id) !== notice || !this.active()) return
        this.close(group, id)
        try {
          this.desktop.focus()
          this.navigate(id)
        } catch (error) {
          console.warn('Insight could not open the notification session', error)
        }
      })
      notice.show()
    } catch (error) {
      this.close(group, id)
      console.warn('Insight desktop notification unavailable', error)
    }
  }

  private close(group: Map<SessionId, Reminder>, id: SessionId): void {
    const notice = group.get(id)
    if (notice === undefined) return
    group.delete(id)
    try { notice.close() }
    catch (error) { console.warn('Insight could not dismiss a desktop notification', error) }
  }
}
