import { toast } from 'sonner'
import { getCanvasViewBinding } from '../canvas-service-binding'
import { collaborationMessage } from './error-message'
import { collaborationHeaderCopy as copy } from './headerCopy'
import type { CreateAction, CreateToolAction } from './nativeMedia'
import type { CollaborationView } from './view'

/**
 * Offer takeover only when session admission stopped a manual creation before submission.
 * @param view - Canvas that received the gesture.
 * @param action - Requested node and position.
 * @param select - Select the committed node while its canvas is still visible.
 */
export async function addSharedNode(view: CollaborationView, action: CreateAction | CreateToolAction, select: (ids: string[]) => void) {
  const graph = view.graph
  if (!graph) return
  const version = graph.version()
  const active = () => getCanvasViewBinding()?.collaboration === view
  const create = async () => {
    const ids = await graph.apply(action, version)
    if (active()) select(ids)
  }
  try {
    await create()
  } catch (error) {
    if (!active()) return
    const { takeoverAvailable, takeoverEpoch } = view.getState()
    if (!takeoverAvailable || !takeoverEpoch || !view.takeOver || !error || typeof error !== 'object' ||
        !('code' in error) || error.code !== 'TAKEOVER_REQUIRED') {
      toast.error(collaborationMessage(error))
      return
    }
    let used = false
    const continueCreation = async () => {
      if (used) return
      used = true
      const current = view.getState()
      if (!active() || !current.takeoverAvailable || current.takeoverEpoch !== takeoverEpoch ||
          graph.version() !== version || !view.takeOver) {
        toast.error(copy.createExpired)
        return
      }
      await view.takeOver()
      if (!active() || graph.version() !== version) {
        toast.error(copy.createExpired)
        return
      }
      await create()
    }
    toast.warning(copy.createConflict, {
      description: copy.takeoverDescription,
      action: { label: copy.takeoverCreate, onClick: () => void continueCreation()
        .catch(failure => toast.error(collaborationMessage(failure))) },
    })
  }
}
