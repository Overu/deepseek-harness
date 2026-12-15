/** Main-owned account credentials carried only over the current Insight Host channel. */
import type { Serializable } from 'node:child_process'

/** The connected Host IPC endpoint used by the credential channel. */
export interface InsightCredentialChild {
  readonly connected: boolean
  send(message: Serializable, callback?: (error: Error | null) => void): boolean
}
import {
  INSIGHT_ACCOUNT_MAX_PENDING_REQUESTS,
  insightAccountRequestId,
  parseInsightAccountHostMessage,
  parseInsightAccountMainMessage,
  type InsightAccountProfile,
  type InsightAccountRequest,
  type InsightAccountRequestId,
  type InsightAccountResult,
} from '../shared/account-protocol.ts'

/** One Host generation's bounded, cancelable account credential exchange. */
export class InsightHostCredentialChannel {
  private child: InsightCredentialChild | undefined
  private host: { stopping(): boolean } | undefined
  private disposed = false
  private readonly credentialRequests = new Map<InsightAccountRequestId, AbortController>()

  /**
   * @param requestCredential - Reads the active account token until canceled or settled.
   * @param readProfile - Returns the current account facts without fetching a token, or undefined after revocation.
   */
  constructor(
    private readonly requestCredential?: (signal: AbortSignal) => Promise<string>,
    private readonly readProfile?: () => InsightAccountProfile | undefined,
  ) {}

  /**
   * Bind one Host generation to its credential-message receiver.
   * @param child - The current Host child.
   * @param host - Its teardown status.
   * @returns Receiver for Insight account messages only.
   */
  attach(child: InsightCredentialChild, host: { stopping(): boolean }): (message: unknown) => boolean {
    if (this.child !== undefined || this.disposed) throw new Error('Insight credential channel already attached or disposed')
    this.child = child
    this.host = host
    return value => this.handleInsightAccountMessage(child, value)
  }

  /** Route only valid current-child Insight account messages before normal Host event parsing. */
  private handleInsightAccountMessage(child: InsightCredentialChild, value: unknown): boolean {
    const message = parseInsightAccountHostMessage(value)
    if (message !== undefined) {
      if (message.kind === 'insight-account-cancel') {
        const controller = this.credentialRequests.get(message.requestId)
        if (controller !== undefined) {
          this.credentialRequests.delete(message.requestId)
          controller.abort()
        }
      } else {
        this.startAccountRequest(child, message)
      }
      return true
    }
    if (!isInsightAccountRequest(value)) return false
    const requestId = insightAccountRequestId(value.requestId)
    if (requestId !== undefined && this.isCurrentCredentialChild(child)) {
      this.sendInsightAccountResponse(child, requestId, { ok: false, reason: 'failed' })
    }
    return true
  }

  /** Both operations share the same request IDs and admission limit. */
  private startAccountRequest(child: InsightCredentialChild, { requestId, operation }: InsightAccountRequest): void {
    if (!this.isCurrentCredentialChild(child)) {
      return
    }
    if (this.credentialRequests.has(requestId)) {
      this.sendInsightAccountResponse(child, requestId, { ok: false, reason: 'failed' })
      return
    }
    if (this.credentialRequests.size >= INSIGHT_ACCOUNT_MAX_PENDING_REQUESTS) {
      this.sendInsightAccountResponse(child, requestId, { ok: false, reason: 'unavailable' })
      return
    }
    if (operation === 'profile') {
      let profile: InsightAccountProfile | undefined
      try {
        profile = this.readProfile?.()
      } catch (_error) {
        this.sendInsightAccountResponse(child, requestId, { ok: false, reason: 'failed' })
        return
      }
      this.sendInsightAccountResponse(child, requestId, profile === undefined
        ? { ok: false, reason: 'unavailable' } : { ok: true, profile })
      return
    }
    if (this.requestCredential === undefined) {
      this.sendInsightAccountResponse(child, requestId, { ok: false, reason: 'unavailable' })
      return
    }
    const controller = new AbortController()
    this.credentialRequests.set(requestId, controller)
    void this.requestCredential(controller.signal).then((accessToken) => {
      if (!this.finishCredentialRequest(child, requestId, controller)) return
      this.sendInsightAccountResponse(child, requestId, { ok: true, accessToken })
    }, () => {
      if (!this.finishCredentialRequest(child, requestId, controller)) return
      this.sendInsightAccountResponse(child, requestId, { ok: false, reason: controller.signal.aborted ? 'cancelled' : 'failed' })
    })
  }

  /** Remove one request only while the child generation and admission state remain current. */
  private finishCredentialRequest(child: InsightCredentialChild, requestId: InsightAccountRequestId, controller: AbortController): boolean {
    if (this.credentialRequests.get(requestId) !== controller) return false
    this.credentialRequests.delete(requestId)
    return this.isCurrentCredentialChild(child)
  }

  /** Reject responses after a closing, failed, disconnected, or replaced child. */
  private isCurrentCredentialChild(child: InsightCredentialChild): boolean {
    return this.child === child && child.connected && !this.disposed && this.host?.stopping() === false
  }

  /** Send a parser-validated response without exposing a credential in diagnostic state. */
  private sendInsightAccountResponse(
    child: InsightCredentialChild, requestId: InsightAccountRequestId, result: InsightAccountResult,
  ): void {
    if (!child.connected) return
    const response = parseInsightAccountMainMessage({ kind: 'insight-account-response', requestId, result })
      ?? parseInsightAccountMainMessage({ kind: 'insight-account-response', requestId, result: { ok: false, reason: 'failed' } })
    if (response === undefined) return
    try {
      child.send(response, () => {})
    } catch (_disconnected) {
      // Child disconnect races are owned by the child lifecycle.
    }
  }

  /** Abort all credential reads before the owning Host is stopped or replaced. */
  dispose(): void {
    this.disposed = true
    for (const controller of this.credentialRequests.values()) controller.abort()
    this.credentialRequests.clear()
  }
}

/** Identify a malformed request that still has a safely correlatable request identifier. */
function isInsightAccountRequest(value: unknown): value is { readonly kind: 'insight-account-request'; readonly requestId: string } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && 'kind' in value && value.kind === 'insight-account-request'
    && 'requestId' in value && typeof value.requestId === 'string'
}
