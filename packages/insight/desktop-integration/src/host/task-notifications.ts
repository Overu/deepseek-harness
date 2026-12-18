/** Live turn results awaiting the owning agent's idle transition. */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '../host.ts'

/**
 * Install live task notifications for the current desktop Host.
 * @param ctx - Plugin context owning the listeners.
 */
export function installTaskNotifications(ctx: Context): void {
  const pending = new Set<Session>()
  const started = new Set<Session>()
  const notify = (session: Session, title: string): void => {
    ctx.emit('insight/notification', { sessionId: session.id, title, body: '点击打开对应会话' })
  }
  ctx.on('session/event', (session, event) => {
    if (session.header.origin === 'subagent') return
    if (event.type === 'turn/start') {
      started.delete(session)
      pending.delete(session)
      return
    }
    if (event.type === 'step/start') {
      started.add(session)
      return
    }
    if (event.type !== 'turn/end') return
    const hasStep = started.delete(session)
    const outcome = event.data.reason.kind
    // Queued input can continue the run without an idle transition. Empty turns have no task result.
    if (outcome === 'error') notify(session, '任务执行失败')
    else if (outcome === 'completed' && hasStep) pending.add(session)
  }, { global: true })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle' && pending.delete(agent.session)) notify(agent.session, '任务已完成')
  }, { global: true })
  ctx.on('agent/disposed', ({ agent }) => {
    pending.delete(agent.session)
    started.delete(agent.session)
  }, { global: true })
}
