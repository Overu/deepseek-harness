import type { VideoEditorSession } from './session'

/** Use a bounded local storage key for exactly one account, environment, canvas and node. */
export async function videoEditorProjectId(session: VideoEditorSession): Promise<string> {
  const value = JSON.stringify([session.environment, session.actorUserId, session.canvasId, session.nodeId, crypto.randomUUID()])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return 'dsh_ve_' + [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}
