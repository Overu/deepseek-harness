import { toast } from 'sonner'
import type { CollaborationView } from './view'
import type { HistoryDirection } from './nativeHistory'
import { collaborationMessage } from './error-message'

/** Toolbar buttons and keyboard shortcuts share the same confirmed history. */
export function runHistory(view: CollaborationView, direction: HistoryDirection) {
  if (!view.getState().canEdit || !view.history?.available(direction)) return
  void view.history.apply(direction).catch(error => toast.error(collaborationMessage(error)))
}

/** A dialog can leave focus on its trigger until the next pointer event. */
export function deferCanvasInput(target: EventTarget | null) {
  const editing = (element: EventTarget | null) => element instanceof Element &&
    !!element.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="dialog"], [role="menu"], [data-collaboration-draft], [data-canvas-ignore-drop="true"]')
  return editing(target) || editing(document.activeElement) || !!document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')
}

export const nodeClipboardMarker = JSON.stringify('insight-flow-nodes')
