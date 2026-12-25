import { CollaborationError, type Decimal } from './protocol'

/** The server discloses the task ID only to the owner and the original runner. */
export type ActiveGroupRun = {
  status: 'ACCEPTED' | 'RUNNING' | 'STOPPING'
} & ({ canInterrupt: true; taskId: Decimal } | { canInterrupt: false; taskId?: never })

export interface GroupRuns {
  read(groupId: string): Promise<ActiveGroupRun | null>
  interrupt(groupId: string, taskId: Decimal): Promise<void>
}

const groupPath = (id: string) => {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(id) || id === '.' || id === '..')
    throw new CollaborationError('INVALID_ARGUMENT', '分组标识无效，请重新读取画布')
  return '/group-runs/' + encodeURIComponent(id)
}
const invalid = () => new CollaborationError('INVALID_PROTOCOL', '无法确认分组任务状态，请刷新后重试')
const isTask = (id: unknown): id is Decimal => typeof id === 'string' && /^[1-9][0-9]{0,18}$/.test(id)

/** Adapt baseline group-run endpoints to the account-bound desktop transport.
 * @param call - Requests relative to the current canvas.
 * @returns Group status and interruption for an exact task ID.
 */
export function createGroupRuns(call: (suffix: string, input?: object) => Promise<unknown>): GroupRuns {
  return {
    async read(id) {
      const value = await call(groupPath(id))
      if (value === null) return null
      if (!value || typeof value !== 'object' || !('status' in value) || !('canInterrupt' in value)) throw invalid()
      const { status } = value
      if (status !== 'RUNNING' && status !== 'ACCEPTED' && status !== 'STOPPING') throw invalid()
      if (value.canInterrupt === false) return { status, canInterrupt: false }
      if (value.canInterrupt !== true || !('taskId' in value) || !isTask(value.taskId)) throw invalid()
      return { status, canInterrupt: true, taskId: value.taskId }
    },
    async interrupt(id, taskId) {
      if (!isTask(taskId)) throw invalid()
      if (await call(groupPath(id) + '/interrupt', { taskId }) !== true) throw invalid()
    },
  }
}

/** Recheck the displayed job and the original view before asking the server to stop it.
 * @param api - Group endpoints of the resident canvas.
 * @param verify - Checks the current view and group and returns the connection generation.
 * @returns A view-scoped reader and interrupt action.
 */
export function groupRunsFor(api: GroupRuns, verify: (id: string, interrupt: boolean) => number): GroupRuns {
  const stopping = new Set<string>()
  return {
    async read(id) {
      const stamp = verify(id, false)
      const result = await api.read(id)
      if (stamp !== verify(id, false)) throw new CollaborationError('VERSION_CONFLICT', '连接已变化，请重新查询组任务')
      return result
    },
    async interrupt(id, taskId) {
      const stamp = verify(id, true)
      if (stopping.has(id)) throw new CollaborationError('EDITOR_BUSY', '正在中断组任务')
      stopping.add(id)
      try {
        const active = await api.read(id)
        if (stamp !== verify(id, true) || !active?.canInterrupt || active.taskId !== taskId || active.status === 'STOPPING')
          throw new CollaborationError('VERSION_CONFLICT', '组任务或中断权限已变化，请重新查询')
        await api.interrupt(id, taskId)
      } finally { stopping.delete(id) }
    },
  }
}
