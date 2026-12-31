import { allCanvasItems } from './graph'
import { CollaborationError } from './protocol'
import type { ToolLease } from './specialty'

type Marker = { node: string; edge: string; kind: 'image' | 'audio' | 'video' }
const pendingError = () => new CollaborationError('COMMAND_RESULT_UNKNOWN', '上次导出尚未确认，请先核对素材库和画布')

/** Record a possible export without retaining an upload address or a material receipt. */
export function createEditorExportMarker(lease: Pick<ToolLease, 'id' | 'environment' | 'snapshot' | 'assertExport'>, tool: 'videoEditorTool' | 'directorDeskTool', storage: Storage = window.localStorage) {
  const snapshot = lease.snapshot()
  const key = 'canvas:editor-export:' + JSON.stringify([lease.environment, snapshot.actorUserId, snapshot.ownerUserId, snapshot.canvasId, lease.id, tool])
  let owned: string | null = null
  let observed = storage.getItem(key)
  async function locked<T>(work: () => T): Promise<T> {
    if (!globalThis.navigator?.locks) throw new CollaborationError('INVALID_PROTOCOL', '当前环境不支持安全恢复导出，请更新客户端')
    return navigator.locks.request(key, { ifAvailable: true }, (lock) => {
      if (!lock) throw new CollaborationError('NODE_BUSY', '正在保存导出结果')
      return work()
    })
  }
  function check() {
    lease.assertExport()
    const current = lease.snapshot()
    if (
      current.actorUserId !== snapshot.actorUserId ||
      current.ownerUserId !== snapshot.ownerUserId ||
      current.canvasId !== snapshot.canvasId
    )
      throw new CollaborationError('READ_ONLY', '画布账号已变化，请重新打开编辑器')
  }
  function read(): Marker | undefined {
    const raw = storage.getItem(key)
    if (raw === null) return undefined
    try {
      const value: unknown = JSON.parse(raw)
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw pendingError()
      const row = value as Record<string, unknown>
      if (typeof row.node !== 'string' || typeof row.edge !== 'string' ||
        ![row.node, row.edge].every(id => /^[a-zA-Z0-9_-]{1,256}$/.test(id)) ||
        (row.kind !== 'image' && row.kind !== 'audio' && row.kind !== 'video')) throw pendingError()
      return { node: row.node, edge: row.edge, kind: row.kind }
    } catch (error) { if (error instanceof SyntaxError) throw pendingError(); throw error }
  }
  function confirmed(marker: Marker) {
    const { nodes, edges } = allCanvasItems(lease.snapshot().graph)
    const source = nodes.find(node => node.id === lease.id)
    const child = nodes.find(node => node.id === marker.node)
    const edge = edges.find(item => item.id === marker.edge)
    return child?.type === marker.kind && typeof child.data.value === 'string' && !!child.data.value && source?.data.value === child.data.value &&
      edge?.source === lease.id && edge.target === marker.node && edge.sourceHandle === marker.kind + '_source' && edge.targetHandle === marker.kind + '_target'
  }
  return {
    get pending() {
      check()
      const raw = storage.getItem(key)
      observed = raw
      if (raw === null || raw === owned) return false
      try {
        const marker = read()
        if (marker && confirmed(marker) && storage.getItem(key) === raw) { storage.removeItem(key); return false }
      } catch (error) { if (!(error instanceof CollaborationError)) throw error }
      return true
    },
    async discard() {
      await locked(() => {
        check()
        if (owned !== null || observed === null || storage.getItem(key) !== observed)
          throw new CollaborationError('NODE_BUSY', '导出记录已变化，请重新打开编辑器')
        storage.removeItem(key)
        observed = null
      })
    },
    async begin(marker: Marker) {
      const claim = () => {
        check()
        if (this.pending) throw pendingError()
        const raw = storage.getItem(key)
        const next = JSON.stringify(marker)
        if (raw !== null && (raw !== owned || raw !== next)) throw pendingError()
        storage.setItem(key, next)
        owned = next
      }
      return locked(claim)
    },
    finish(marker: Marker) {
      check()
      if (owned !== JSON.stringify(marker) || storage.getItem(key) !== owned) throw pendingError()
      storage.removeItem(key)
      owned = null
    },
  }
}
