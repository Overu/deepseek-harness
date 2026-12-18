/** Translate the signed-in workspace's approval state into retractable session reminders. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { z } from 'zod'
import type { NotificationView, SessionNotification } from '../shared/notifications.ts'

/** Session destination accepted from the current Host or primary workspace. */
export const notificationSessionId = z.string().min(1).max(512).transform(value => brandString<SessionId>(value))

/** Renderer messages carry approval identities only. Display text stays in the trusted plugin. */
const workspace = z.strictObject({
  current: notificationSessionId.nullable(),
  approvals: z.array(z.strictObject({
    sessionId: notificationSessionId, key: z.string().min(1).max(1024), kind: z.enum(['approval', 'plan-review']),
  })).max(1024),
})

/** A stable key keeps a pending interaction from alerting again on unrelated view changes. */
export interface PendingNotification extends SessionNotification {
  readonly key: string
}

/**
 * @param input - Workspace state from the authenticated main frame.
 * @returns The visible session and its workspace's active reminders.
 */
export function workspaceNotifications(input: unknown): { current: SessionId | null; pending: Map<SessionId, PendingNotification> } {
  const result = workspace.safeParse(input)
  if (!result.success) throw new TypeError('Invalid Insight notification view')
  const { current, approvals }: NotificationView = result.data
  const pending = new Map<SessionId, PendingNotification>()
  for (const { sessionId, key, kind } of approvals) {
    pending.set(sessionId, {
      sessionId, key: `${kind}:${key}`,
      title: kind === 'plan-review' ? '计划等待审批' : '需要你的审批',
      body: '点击打开对应会话',
    })
  }
  return { current, pending }
}
