/** Session-backed Agent for media tools that only read identity and history. */
import type { Agent } from '@deepseek-ai/dsh-agent'

/** Create the Agent view used by media tools.
 * @param session - Detached test Session.
 * @returns Agent with matching Session identity.
 */
export function mediaAgent(session: Agent['session']): Agent {
  return { id: session.id, session } as Agent
}
