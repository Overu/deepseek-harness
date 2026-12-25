import { EditorCore } from '@ve/core'
import { observeVideoDraftWithEditor } from './capture'

/** Observe the active baseline editor while it is open. */
export function observeVideoDraft(...args: Parameters<typeof observeVideoDraftWithEditor> extends [unknown, ...infer Tail] ? Tail : never) {
  return observeVideoDraftWithEditor(EditorCore.getInstance(), ...args)
}
