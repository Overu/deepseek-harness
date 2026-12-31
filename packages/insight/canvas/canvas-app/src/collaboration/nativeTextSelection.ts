import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { collaborationMessage } from './error-message'
import { CollaborationError } from './protocol'
import type { CollaborationView } from './view'

/** Coalesce rapid clicks without losing a deselection while the lock request is in flight. */
export function useNativeTextSelection(view?: CollaborationView) {
  const handler = useRef<((id: string | null) => void) | undefined>(undefined)
  useEffect(() => {
    if (!view) return
    let active = true
    let pending: string | null | undefined
    let acquiring: string | null | undefined
    const run = async () => {
      while (active && pending !== undefined) {
        const target = pending
        pending = undefined
        acquiring = target
        try {
          if (view.getState().nativePending) await view.graph?.flushParameters?.()
          const current = view.getState()
          if (target === null) {
            if (current.locked && current.selectedId) await view.release(current.selectedId)
          } else if (current.occupancy.get(target)?.owned === false) {
            if (current.locked && current.selectedId && current.selectedId !== target) await view.release(current.selectedId)
          } else if (current.status === 'ready' && (current.canEdit || current.saving)) {
            try { await view.select(target) }
            catch (error) {
              if (!(error instanceof CollaborationError) || error.code !== 'NODE_LOCKED') throw error
            }
          }
        } catch (error) {
          if (active) toast.error(collaborationMessage(error))
        } finally {
          acquiring = undefined
        }
      }
    }
    handler.current = (target) => {
      pending = acquiring === target ? undefined : target
      if (acquiring === undefined) void run()
    }
    return () => { active = false; handler.current = undefined }
  }, [view])
  return view ? (id: string | null) => handler.current?.(id) : undefined
}
