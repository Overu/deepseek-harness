import { canvasCollaborationCopy as copy } from '../locales'

/** Errors from the resident service use another window's Error constructor. */
export function collaborationMessage(error: unknown): string {
  if (!error || typeof error !== 'object') return copy.failed
  if ('code' in error && error.code === 'NODE_LOCKED') return copy.lockedByOther
  return 'message' in error && typeof error.message === 'string' && error.message.trim() ? error.message : copy.failed
}
