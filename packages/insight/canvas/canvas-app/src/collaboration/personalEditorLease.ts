import type { Node, Edge } from '@xyflow/react'
import { isEqual } from 'lodash-es'
import type { CanvasViewBinding } from '../canvas-service-binding'
import { mergePatch } from './drafts'
import { CollaborationError, type CanvasSnapshot, type JsonObject } from './protocol'
import type { LocalEditorLease } from './localEditors'

interface PersonalScope {
  binding: CanvasViewBinding
  canvasId: string
  actor: { userId: string; environment: string }
  assertActive(): Node
  checkAccount(): Promise<void>
}
const json = (value: unknown): JsonObject => JSON.parse(JSON.stringify(value)) as JsonObject

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function publishCommittedFields(before: Record<string, unknown>, committed: Record<string,
  unknown>, current: Record<string, unknown>): Record<string, unknown> {
  const next = { ...current }
  const sameField = (left: Record<string, unknown>, right: Record<string, unknown>, key: string) =>
    Object.hasOwn(left, key) === Object.hasOwn(right, key) && isEqual(left[key], right[key])
  for (const key of new Set([...Object.keys(before), ...Object.keys(committed)])) {
    if (sameField(before, committed, key)) continue
    if (sameField(before, current, key)) {
      if (Object.hasOwn(committed, key)) next[key] = committed[key]
      else delete next[key]
    } else if (object(before[key]) && object(committed[key]) && object(current[key])) {
      next[key] = publishCommittedFields(before[key], committed[key], current[key])
    }
  }
  return next
}

/** Fill in the media state required by personal renderers but omitted from shared create commands.
 * @param data - The exported media node's stored fields.
 * @returns The same fields with the completed media result.
 */
export function personalExportData(data: Node['data']) {
  return { ...data, taskInfo: { status: 'success' }, product: data.product ?? [{ value: data.value }] }
}

/** Run editor output plans through the personal canvas queue and its native row version. */
export function createPersonalEditorLease(scope: PersonalScope, id: string, project: LocalEditorLease['project']): LocalEditorLease {
  const sourceInputs = () => {
    const { nodes, edges } = scope.binding.store.getState()
    return JSON.stringify(edges.filter(edge => edge.target === id).map(edge => [edge.id, edge.source, edge.sourceHandle, edge.targetHandle,
      nodes.find(node => node.id === edge.source)?.data.value]))
  }
  const initialInputs = sourceInputs()
  const assertActive = () => { scope.assertActive() }
  const assertExport = () => {
    assertActive()
    if (sourceInputs() !== initialInputs) throw new CollaborationError('VERSION_CONFLICT', '输入节点已变化，请保存工程后重新打开编辑器')
  }
  const snapshot = (): CanvasSnapshot => {
    assertActive()
    const state = scope.binding.store.getState()
    if (state.versionNumber === undefined || state.versionNumber === null)
      throw new CollaborationError('VERSION_CONFLICT', '画布版本尚未确认，请重新打开')
    const version = String(state.versionNumber)
    return { canvasId: scope.canvasId, actorUserId: scope.actor.userId, ownerUserId: scope.actor.userId, isOwner: true,
      name: '', collaborationMode: 'LEGACY', collaborationVersion: version, versionNumber: state.versionNumber, writeProtocol: 'LEGACY',
      permissions: { canRead: true, canEdit: true, canExecute: true },
      graph: { nodes: state.nodes.map(node => ({ ...json(node), id: node.id, type: node.type ?? '', position: node.position, data: json(node.data) })),
        edges: state.edges.map(edge => ({ ...json(edge), id: edge.id, source: edge.source, target: edge.target })) },
      nodeRevisions: Object.fromEntries(state.nodes.map(node => [node.id, version])),
      edgeRevisions: Object.fromEntries(state.edges.map(edge => [edge.id, version])) }
  }
  return {
    id, environment: scope.actor.environment, project, snapshot, assertActive, assertExport,
    recordActivity: assertActive,
    subscribe: listener => scope.binding.store.subscribe(listener),
    catalog: () => scope.binding.store.getState(),
    async commit(operations) {
      if (!operations.length) return
      await scope.checkAccount()
      const version = String(scope.binding.store.getState().versionNumber)
      let added: Node[] = [], edges: Edge[] = [], updated: Node[] = [], addedEdges: Edge[] = []
      const before = new Map<string, JsonObject>()
      await scope.binding.store.getState().actions.partialUpdate(scope.canvasId, () => {
        assertExport()
        const state = scope.binding.store.getState()
        if (String(state.versionNumber) !== version) throw new CollaborationError('VERSION_CONFLICT', '画布已更新，请重新导出')
        added = []; updated = []; edges = [...state.edges]; addedEdges = []; before.clear()
        for (const operation of operations) {
          if (operation.type === 'createNode') {
            if (state.nodes.some(node => node.id === operation.nodeId)) throw new CollaborationError('VERSION_CONFLICT', '导出节点已存在，请核对画布')
            added.push({ ...operation.extra, id: operation.nodeId, type: operation.nodeType,
              position: operation.position, data: personalExportData(operation.data) })
          } else if (operation.type === 'createEdge') {
            if (edges.some(edge => edge.id === operation.edgeId)) throw new CollaborationError('VERSION_CONFLICT', '导出连线已存在，请核对画布')
            const edge = { ...operation.extra, id: operation.edgeId, source: operation.sourceNodeId, target: operation.targetNodeId,
              sourceHandle: operation.sourceHandle, targetHandle: operation.targetHandle }
            edges.push(edge)
            addedEdges.push(edge)
          } else if (operation.type === 'patchNode') {
            const node = state.nodes.find(node => node.id === operation.nodeId)
            if (!node || operation.nodeRevision !== version) throw new CollaborationError('VERSION_CONFLICT', '导出节点已变化，请重新打开编辑器')
            before.set(node.id, json(node))
            const next = mergePatch(json(node), operation.patch ?? {})
            for (const path of operation.removePaths ?? []) {
              const keys = path.slice(1).split('/').map(key => key.replace(/~1/g, '/').replace(/~0/g, '~'))
              let target = next
              for (const key of keys.slice(0, -1)) {
                const value = target[key]
                if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CollaborationError('INVALID_ARGUMENT', '工程字段无法更新')
                target = value
              }
              delete target[keys[keys.length - 1]]
            }
            updated.push({ ...node, ...next, id: node.id, position: node.position, data: json(next.data) })
          } else throw new CollaborationError('INVALID_ARGUMENT', '个人编辑器不支持此画布操作')
        }
        return { addNodes: added, updateNodes: updated, allEdges: edges }
      }, undefined, scope.actor.userId, scope.actor.environment, async () => {
        await scope.checkAccount()
        const state = scope.binding.store.getState()
        const patches = new Map(updated.map(node => [node.id, node]))
        const currentNodes = new Set(state.nodes.map(node => node.id))
        const currentEdges = new Set(state.edges.map(edge => edge.id))
        state.actions.setNodes([...state.nodes.map((node) => {
          const committed = patches.get(node.id)
          const previous = before.get(node.id)
          return committed && previous ? { ...node, ...publishCommittedFields(previous, committed, node) } : node
        }), ...added.filter(node => !currentNodes.has(node.id))])
        state.actions.setEdges([...state.edges, ...addedEdges.filter(edge => !currentEdges.has(edge.id))])
        state.actions.recordSnapshot()
      })
    },
  }
}
