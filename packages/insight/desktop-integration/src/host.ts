/** Account services and desktop notifications for trusted Host plugins. */
import { InsightAccount } from './host/account-service.ts'
import type { SessionNotification } from './shared/notifications.ts'

export type { SessionNotification } from './shared/notifications.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Request a desktop notification that opens the specified session on click.
     * @mode emit
     * @param notice - Safe display text and destination chosen by the originating Host plugin.
     */
    'insight/notification'(notice: SessionNotification): void
  }
  interface Context {
    insightAccount: InsightAccount
  }
}

/** Public Host-only service types for Insight Desktop integrations. */
export {
  InsightAccount,
  InsightAccountAccessError,
  type InsightAccountAccessFailure,
  type InsightAccountScheduler,
  type InsightAccountServiceOptions,
  type InsightAccountTransport,
} from './host/account-service.ts'
export { InsightHttpClient, InsightRequestNotSentError, type InsightHttpClientOptions } from './shared/http-client.ts'
/** Fixed service bases shared by authenticated Host integrations. */
export { desktopServiceEnvironment, skillProxyServiceBaseUrl, uploadCenterServiceBaseUrl } from './shared/service-environment.ts'
/** Authenticated NDJSON transport shared by Host-only skill consumers. */
export { createInsightSkillProxyRequest, InsightSkillProxyError } from './host/skill-proxy-request.ts'
