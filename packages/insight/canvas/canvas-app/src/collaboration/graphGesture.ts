import { CollaborationError } from './protocol'
import type { GraphAction } from './graphActions'
import type { GraphGesture } from './view'

/** Keep the lock request and the final pointer coordinates in one serialized operation. */
export function graphGesture(run: (drop: () => Promise<GraphAction>, check: () => void) => Promise<string[]>): GraphGesture {
  let cancelled = false
  let ended = false
  let grant!: () => void
  let fail!: (error: unknown) => void
  const ready = new Promise<void>((resolve, reject) => { grant = resolve; fail = reject })
  let complete!: (action: GraphAction | undefined) => void
  const result = new Promise<GraphAction | undefined>((resolve) => { complete = resolve })
  function check() {
    if (cancelled) throw new CollaborationError('DRAG_INVALIDATED', '操作已取消，请重新拖动')
  }
  const saved = run(async () => {
    check()
    grant()
    const action = await result
    check()
    if (!action) throw new CollaborationError('DRAG_INVALIDATED', '拖动已结束')
    return action
  }, check)
  // A cancelled pointer may never call finish. Both outcomes still belong to the original gesture.
  void saved.catch(fail)
  void ready.catch(() => { /* finish also reports acquisition failures. */ })
  return {
    ready,
    async finish(action) {
      check()
      if (ended) throw new CollaborationError('DRAG_INVALIDATED', '拖动已结束')
      ended = true
      complete(structuredClone(action))
      return saved
    },
    cancel() {
      cancelled = true
      complete(undefined)
    },
  }
}
