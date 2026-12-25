import { assignNodeTitles } from '../legacy/src/components/canvasFlow/utils/nodeNaming'
import { CanvasAgentError, type CanvasAssetInput, type NodeDraft, type NodePlacement } from '../../src/shared/canvas-agent-protocol'
import { createAgentAssetNode, createAgentNode, getAgentGenerationCounts } from './agent-node-policy'
import { placeAgentNodes } from './agent-node-placement'
import { allCanvasItems } from './collaboration/graph'
import type { ModelCatalog } from './collaboration/nativeMedia'
import type { CanvasSnapshot, EditOperation, Json, JsonObject } from './collaboration/protocol'

export type AgentCreateAction = { type: 'agentCreate'; input: { kind: 'node'; node: NodeDraft } | { kind: 'asset'; asset: CanvasAssetInput } }

/** Plan the original Agent creation semantics against a confirmed collaboration snapshot. */
export function planAgentCreate(snapshot: CanvasSnapshot, action: AgentCreateAction, catalog: ModelCatalog): EditOperation {
  const graph = allCanvasItems(snapshot.graph)
  const state = { ...catalog, ...graph }
  const input = action.input.kind === 'node' ? action.input.node : action.input.asset
  const placement: NodePlacement = input.placement ?? (input.position ? { mode: 'absolute', position: input.position } : { mode: 'auto' })
  const draft = action.input.kind === 'node' ? createAgentNode(state, action.input.node) : createAgentAssetNode(state, action.input.asset)
  if (action.input.kind === 'node' && action.input.node.type !== 'text') {
    const params = draft.data.params as Record<string, unknown>
    if (!params.model || !getAgentGenerationCounts(state, draft)) throw new CanvasAgentError('CONFIGURATION_ERROR', '当前节点类型没有可用的原生默认模型或参数')
  }
  const [placed] = placeAgentNodes([draft], graph.nodes, placement)
  const [node] = assignNodeTitles({ existingNodes: graph.nodes, existingEdges: graph.edges, nodesToAdd: [placed], mode: 'auto' })
  const clean = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json
  const nodeData: Record<string, unknown> = node.data
  const data: JsonObject = {}
  const extra: JsonObject = {}
  for (const field of ['title', 'params', 'value', 'titleStyle', 'dimensionMeta', 'type']) {
    if (nodeData[field] != null) data[field] = clean(nodeData[field])
  }
  for (const field of ['measured', 'width', 'height'] as const) {
    if (node[field] != null) extra[field] = clean(node[field])
  }
  return { type: 'createNode', nodeId: node.id, nodeType: String(node.type), position: node.position, data, extra }
}
