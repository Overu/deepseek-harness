/** Synchronize the visible session and answerable approvals with the desktop shell. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-approval/client'
import type {} from '@deepseek-ai/dsh-client-ui-user-questions/client'
import type { NotificationBridge, NotificationView } from '../shared/notifications.ts'

type Approval = NotificationView['approvals'][number]

function approvalKind(interaction: SessionPendingInteraction): Approval['kind'] | undefined {
  switch (interaction.kind) {
    case 'approval':
      return interaction.answerable ? 'approval' : undefined
    case 'plan-review':
    case 'question':
      if (interaction.review !== undefined || interaction.getSnapshot().closed) return
      if (interaction.kind === 'plan-review') return 'plan-review'
      return interaction.questions.some(question => question.intent?.kind === 'approval') ? 'approval' : undefined
    default:
      // Other plugins can register interactions unrelated to approvals.
      return
  }
}

/**
 * Install the desktop notification bridge when its workspace services are ready.
 * @param ctx - Client context owning the workspace subscriptions.
 */
export function installNotifications(ctx: Context): void {
  const desktop = (globalThis as typeof globalThis & { dshDesktop?: { notifications?: NotificationBridge } }).dshDesktop
  const bridge = desktop?.notifications
  if (bridge === undefined) return
  ctx.inject(['sessions', 'uiSession', 'uiWorkspace'], (scope) => {
    let last: string | undefined
    let pendingActivation: SessionId | undefined
    const activate = (id: SessionId): void => {
      const list = scope.sessions.list.getSnapshot()
      pendingActivation = list.phase === 'ready' ? undefined : id
      if (list.phase === 'ready' && list.byId[id] !== undefined) scope.uiWorkspace.openSession(id)
    }
    const publish = (): void => {
      if (pendingActivation !== undefined) activate(pendingActivation)
      const list = scope.sessions.list.getSnapshot()
      const current = Object.values(list.byId).find(row => (row.retainedBy.mainView ?? 0) > 0)?.id ?? null
      const approvals: Approval[] = []
      for (const interaction of scope.uiSession.pendingInteractions.getSnapshot().values()) {
        const kind = approvalKind(interaction)
        if (kind !== undefined) approvals.push({ sessionId: interaction.sessionId, key: interaction.callId ?? interaction.key, kind })
      }
      const view = { current, approvals }
      const serialized = JSON.stringify(view)
      if (serialized === last) return
      last = serialized
      void bridge.update(view).catch((error: unknown) => {
        if (last === serialized) last = undefined
        console.warn('Insight could not synchronize desktop notifications', error)
      })
    }
    scope.effect(() => {
      const stopList = scope.sessions.list.subscribe(publish)
      const stopPending = scope.uiSession.pendingInteractions.subscribe(publish)
      const stopActivation = bridge.onActivate(activate)
      publish()
      return () => {
        stopList()
        stopPending()
        stopActivation()
        void bridge.update(null).catch((error: unknown) => {
          console.warn('Insight could not detach desktop notifications', error)
        })
      }
    }, 'insight desktop notification workspace')
  })
}
