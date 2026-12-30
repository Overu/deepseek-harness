type PendingVideoTask =
  | { kind: 'none' | 'unknown' }
  | { kind: 'accepted'; taskId: string; childNodeIds: string[] }

/** Read the local submission marker without treating an accepted task as an unknown submission. */
export function readPendingVideoTask(value: string | null): PendingVideoTask {
  if (value === null) return { kind: 'none' }
  if (value === 'pending') return { kind: 'unknown' }
  try {
    const record: unknown = JSON.parse(value)
    if (record && typeof record === 'object' && 'taskId' in record &&
        typeof record.taskId === 'string' && record.taskId &&
        (!('childNodeIds' in record) || (Array.isArray(record.childNodeIds) &&
          record.childNodeIds.every(item => typeof item === 'string' && item)))) {
      return { kind: 'accepted', taskId: record.taskId,
        childNodeIds: 'childNodeIds' in record && Array.isArray(record.childNodeIds) ? record.childNodeIds : [] }
    }
  } catch {
    return { kind: 'unknown' }
  }
  return { kind: 'unknown' }
}
