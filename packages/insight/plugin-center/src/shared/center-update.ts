/** Local account Host messages. No package spec, credentials or remote links cross this boundary. */
export const centerUpdatePath = '/insight/center-update'

export interface CenterStatus {
  protocolVersion: 1
  phase: 'idle' | 'checking' | 'current' | 'available' | 'installing' | 'repairing' | 'restart-required'
    | 'installed' | 'paused' | 'unavailable' | 'failed' | 'disabled'
  currentVersion?: string
  targetVersion?: string
  candidateId?: string
  operationId?: string
  message?: string
  canRetry?: boolean
}
