/** Forward trusted Host plugin notifications over the private Desktop IPC connection. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '../host.ts'

/**
 * Deliver session notifications while the parent Desktop process is connected.
 * @param ctx - Host context owning the IPC listener.
 */
export function installNotificationTransport(ctx: Context): void {
  ctx.on('insight/notification', ({ sessionId, title, body }) => {
    if (!process.connected || process.send === undefined) return
    try {
      process.send({ kind: 'insight-notification', sessionId, title, body }, (error) => {
        if (error) ctx.logger.warn(`Desktop notification delivery failed: ${error.message}`)
      })
    } catch (error) {
      ctx.logger.warn(`Desktop notification delivery failed: ${String(error)}`)
    }
  }, { global: true })
}
