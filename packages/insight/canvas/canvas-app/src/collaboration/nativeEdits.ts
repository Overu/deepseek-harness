import { useSyncExternalStore } from 'react'
import type { CollaborationView } from './view'

const idle = () => false
const empty = () => () => {}

/** Keep the live input while an earlier receipt is updating the confirmed node.
 * @param view - Current canvas binding.
 * @param id - Node owning the editor.
 * @returns Whether this node has unconfirmed native panel input.
 */
export function useNativePending(view: CollaborationView | undefined, id: string): boolean {
  return useSyncExternalStore(view?.subscribe ?? empty, view ? () => view.getState().nativePending === id : idle, idle)
}

/** Wait for the same selection's parameter command before quoting or changing selection.
 * @param view - Current canvas binding.
 * @param id - Optional required target.
 * @returns Completion after the last pending receipt, rejecting stale or failed submissions.
 */
export async function flushNativeEdits(view: CollaborationView, id?: string): Promise<void> {
  await view.graph?.flushParameters?.(id)
}
