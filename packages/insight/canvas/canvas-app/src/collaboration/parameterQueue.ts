import { conflict } from './nativeGraph'
import type { NativeParameterEdit } from './nativeParameters'

/** One resident writer owns all pending input for the selected node. */
export class ParameterQueue {
  private edits: NativeParameterEdit[] = []
  private sending: NativeParameterEdit[] = []
  private timer?: ReturnType<typeof setTimeout>
  private flight?: Promise<void>

  constructor(
    readonly id: string,
    private readonly check: () => void,
    private readonly write: (edits: NativeParameterEdit[]) => Promise<void>,
    private readonly finish: (error?: unknown) => void,
  ) {}

  change(id: string, edit: NativeParameterEdit) {
    if (this.id !== id) throw conflict()
    this.check()
    const last = this.edits.at(-1)
    const next = structuredClone(edit)
    if (last && 'tool' in last && 'tool' in next) {
      next.tool = { ...last.tool, ...next.tool }
      this.edits.pop()
    }
    if (last && 'prompt' in next && 'prompt' in last) this.edits.pop()
    if (last && 'key' in next && 'key' in last && next.key === last.key) {
      if (next.key === 'duration') this.edits.pop()
      if (next.key === 'seniorParams' && last.value && typeof last.value === 'object' && next.value && typeof next.value === 'object') {
        next.value = { ...last.value, ...next.value }
        this.edits.pop()
      }
    }
    this.edits.push(next)
    if (this.flight) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      // finish reports the failure to the resident view even if the panel unmounted.
      void this.flush().catch(() => undefined)
    }, 'tool' in edit || 'prompt' in edit || ('key' in edit && ['seniorParams', 'duration'].includes(edit.key)) ? 500 : 0)
  }

  flush(): Promise<void> {
    clearTimeout(this.timer)
    if (!this.flight) this.flight = Promise.resolve().then(async () => {
      try {
        while (this.edits.length) {
          this.check()
          this.sending = this.edits.splice(0)
          await this.write(this.sending)
          this.sending = []
        }
        this.finish()
      } catch (error) {
        this.finish(error)
        throw error
      }
    })
    return this.flight
  }

  recoveryText() {
    const edits = this.sending.concat(this.edits)
    if (edits.every(edit => 'prompt' in edit)) return edits.at(-1)?.prompt ?? ''
    return JSON.stringify({ nodeId: this.id, edits }, null, 2)
  }

  cancel() {
    clearTimeout(this.timer)
    this.edits = []
  }
}
