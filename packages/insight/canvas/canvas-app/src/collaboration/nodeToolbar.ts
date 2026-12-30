import { useSyncExternalStore } from 'react'
import type { CollaborationView } from './view'

const subscribeEmpty = () => () => {}
const notOccupied = () => false

/**
 * Observe whether another collaborator holds this node.
 * @param view Current canvas view, if collaboration is active.
 * @param id Node whose occupancy controls the toolbar.
 * @returns Whether another collaborator currently holds the node.
 */
export function useNodeHeldByOther(view: CollaborationView | undefined, id: string | undefined): boolean {
  return useSyncExternalStore(view?.subscribe ?? subscribeEmpty,
    () => !!id && view?.getState().occupancy.get(id)?.owned === false, notOccupied)
}
