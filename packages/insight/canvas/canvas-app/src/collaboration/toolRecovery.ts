import { toolFinished, type CanvasToolRuns, type ToolRecord } from './toolRuns'

export interface ToolResident {
  connected(): boolean
  notify(): void
  balance(): void
  recover(): Promise<void>
}

/** Receipts are durable before graph recovery. Keep retrying a failed projection until it catches up. */
export function trackToolResults(api: CanvasToolRuns | undefined, resident: ToolResident,
  records: () => ToolRecord[], submitting: ReadonlySet<string>) {
  let refreshing: Promise<void> | undefined
  const unapplied = new Set<string>()
  const recover = async (record: ToolRecord) => {
    await resident.recover()
    if (!resident.connected()) return
    if (record.projectionPending) await api?.confirmProjection(record)
    resident.balance()
    unapplied.delete(record.intent.commandId)
    resident.notify()
  }
  const refresh = () => {
    refreshing ??= (async () => {
      if (!api || !resident.connected()) return
      let failure: unknown
      for (const record of records()) {
        if (!resident.connected()) return
        const { commandId, payload } = record.intent
        if (submitting.has(payload.nodeId)) continue
        try {
          if (record.projectionPending || unapplied.has(commandId)) await recover(record)
          if (toolFinished(record) || !resident.connected()) continue
          const next = record.accepted ? await api.read(record) : await api.resolve(record, true)
          if (next.accepted && (!record.accepted || toolFinished(next) || next.task?.imageTaskId !== record.task?.imageTaskId)) {
            unapplied.add(commandId)
            if (resident.connected()) await recover(next)
          } else resident.notify()
        } catch (error) {
          // Other nodes can complete even if one command has an unavailable receipt.
          failure ??= error
        }
      }
      if (failure) throw failure
    })().finally(() => { refreshing = undefined })
    return refreshing
  }
  return refresh
}
