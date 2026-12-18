/** JSON-safe types for account-bound Insight history queries. */

/** A bounded page; nextOffset is absent at the end of the observed result. */
export interface InsightQueryPage<T> {
  readonly items: readonly T[]
  readonly nextOffset?: number
  readonly incomplete: readonly string[]
}

/** One Session with the number of distinct human-input turns in its own log. */
export interface InsightSessionSummary {
  readonly sessionId: string
  readonly createdAt: number
  readonly lastActivityAt: number
  readonly questionTurns: number
  readonly live: boolean
  readonly persisted: boolean
  readonly incomplete: boolean
}

/** A page of serialized, redacted event JSON tied to one canonical Session snapshot. */
export interface InsightSessionPage extends InsightQueryPage<string> {
  readonly capturedThroughSeq: number | null
  readonly inheritedEventCount: number
}

/** Error observations retain their event or runtime payload as redacted JSON. */
export interface InsightErrorObservation {
  readonly time: number
  readonly source: 'session' | 'runtime'
  readonly event: string
}
