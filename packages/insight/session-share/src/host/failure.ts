/** Public failures contain no session text, filesystem details or key material. */
import { HarnessError } from '@deepseek-ai/dsh-error'

type Reason = 'unavailable' | 'forbidden' | 'invalid' | 'changed' | 'busy' | 'empty'
  | 'authorization_failed' | 'upload_failed' | 'cors_denied'
  | 'sensitive' | 'missing_attachment' | 'too_large' | 'site_unavailable' | 'write_failed' | 'unverified' | 'expired'

/** A share request failed before a verified link could be returned. */
export class ShareFailure extends HarnessError {
  constructor(readonly reason: Reason, options?: ErrorOptions) {
    super(`Unable to share session (${reason})`, `SHARE_${reason.toUpperCase()}`, options)
  }
}
