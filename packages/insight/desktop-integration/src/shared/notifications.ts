/** Session notifications and signed-in workspace state. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Use single-line, lock-screen-safe copy without conversation content or credentials. */
export interface SessionNotification {
  readonly sessionId: SessionId
  /** Up to 128 UTF-16 code units. */
  readonly title: string
  /** Up to 512 UTF-16 code units. */
  readonly body: string
}

/** The currently displayed conversation and answerable approvals in the signed-in workspace. */
export interface NotificationView {
  readonly current: SessionId | null
  readonly approvals: readonly {
    readonly sessionId: SessionId
    readonly key: string
    readonly kind: 'approval' | 'plan-review'
  }[]
}

/** The workspace reports view changes and receives navigation requests after a native click. */
export interface NotificationBridge {
  /**
   * @param view - Current workspace or null when the listener detaches.
   * @returns Completion of the Main process update.
   */
  update(view: NotificationView | null): Promise<void>
  /**
   * @param listener - Receives a session identity after a notification click.
   * @returns A disposer for this listener.
   */
  onActivate(listener: (sessionId: SessionId) => void): () => void
}
