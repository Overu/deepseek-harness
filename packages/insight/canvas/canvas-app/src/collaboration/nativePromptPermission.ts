import type { CollaborationViewState } from './view'

/** Check the active lease before accepting a native prompt input.
 * @param state - Current collaboration state.
 * @param nodeId - The node rendered by the prompt.
 * @returns Whether the editor may accept input for this node.
 */
export function canEditNativePrompt(state: CollaborationViewState | undefined, nodeId: string | undefined): boolean {
  return !!(
    nodeId &&
    state?.selectedId === nodeId &&
    state.locked &&
    state.connected &&
    !state.conflict &&
    (state.canEdit || state.nativePending === nodeId)
  )
}
