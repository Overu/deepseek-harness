import { expect, it } from 'vitest'
import { protectToolInputs } from '../src/collaboration/graph'
import { planGraphAction } from '../src/collaboration/graphActions'
import { planNativeParameters } from '../src/collaboration/nativeParameters'
import type { CanvasSnapshot, JsonObject } from '../src/collaboration/protocol'
import { readOcr } from '../src/collaboration/toolOcr'

function plan(type: string, data: JsonObject, tool: JsonObject) {
  const snapshot = { graph: { nodes: [{ id: 't', position: { x: 0, y: 0 }, type, data }], edges: [] }, nodeRevisions: { t: '7' } } as CanvasSnapshot
  return planNativeParameters(snapshot, 't', [{ tool }], { modelsMap: {}, modelNodePermission: {} })
}

it('limits native controls to editable parameters without replacing other versions’ fields', () => {
  const data = { params: { resolution: '2K', extension: { keep: true } } }
  expect(plan('highDefinitionTool', data, { resolution: '4K' })).toEqual([
    { type: 'patchNode', nodeId: 't', nodeRevision: '7', patch: { data: { params: { resolution: '4K' } } }, removePaths: [] },
  ])
  for (const patch of [{ taskInfo: {} }, { product: [] }, { resolution: { nested: 1 } }, { table: {} }]) {
    expect(() => plan('highDefinitionTool', data, patch)).toThrow()
  }
  expect(() => plan('image', data, { resolution: '4K' })).toThrow()
  expect(() => plan('storyboardTool', {}, { table: { data: [] } })).toThrow()
  expect(() => plan('multiViewTool', {}, { zoom: Number.NaN })).toThrow()
  expect(() => plan('poseTool', { taskInfo: { status: 'running' } }, { createMode: 'consult' })).toThrow()
})

it('round-trips replacement text against the recognized task without mutating polygons or task data', () => {
  const result = { editTexts: ['old'], recTexts: ['before'], recPolys: [[[1, 2]]], future: 7 }
  for (const representation of [result, JSON.stringify(result)]) {
    const ocrInfo = { status: 'success', taskId: '42', result: representation }
    expect(readOcr(ocrInfo)?.result?.recPolys).toEqual(result.recPolys)
    expect(plan('textRedrawTool', { ocrInfo }, { editTexts: ['new'] })[0]).toMatchObject({
      patch: { data: { ocrInfo: { taskId: '42', result: { editTexts: ['new'] } } } },
    })
    expect(() => plan('textRedrawTool', { ocrInfo }, { editTexts: [] })).toThrow()
    expect(ocrInfo.result).toEqual(representation)
  }
  expect(readOcr({ status: 'success', taskId: '42', result: '{' })).toBeUndefined()
})

it('positions quick-connect inputs outside nested groups and rejects parent cycles', () => {
  const group = { id: 'outer', type: 'group', position: { x: 600, y: 300 }, data: {} }
  const inner = { ...group, id: 'inner', parentId: 'outer' }
  const tool = { ...inner, id: 'tool', type: 'highDefinitionTool', parentId: 'inner', position: { x: 20, y: 50 } }
  const snapshot = { graph: { nodes: [group, inner, tool], edges: [] }, nodeRevisions: { tool: '4' } } as CanvasSnapshot
  const connect = () => planGraphAction(snapshot, { type: 'createInputs', id: 'tool' }, { modelsMap: {}, modelNodePermission: {} })
  expect(connect()[0]).toMatchObject({ type: 'createNode', nodeType: 'image', position: { x: 680, y: 650 } })
  inner.parentId = 'inner'
  expect(connect).toThrow('节点分组关系无效')
})

it('compares incoming edge order, edge revisions and distinct source revisions in the export command', () => {
  const snapshot = { graph: { nodes: [], edges: [
    { id: 'e2', source: 's', target: 't' }, { id: 'e1', source: 's', target: 't' }, { id: 'out', source: 't', target: 'other' },
  ] }, nodeRevisions: { s: '5', t: '7' }, edgeRevisions: { e2: '8', e1: '1' } } as CanvasSnapshot
  const patch = { type: 'patchNode' as const, nodeId: 't', nodeRevision: '7', patch: { data: { value: 'result' } }, removePaths: [] }
  expect(protectToolInputs(snapshot, 't', [patch])).toEqual([
    { type: 'reorderEdges', targetNodeId: 't', edgeIds: ['e2', 'e1'], expectedEdgeRevisions: { e2: '8', e1: '1' } },
    { type: 'patchNode', nodeId: 's', nodeRevision: '5', patch: {}, removePaths: [] }, patch,
  ])
})

it('accepts the video processing controls while rejecting unrelated fields', () => {
  const params = { algorithmTaskType: 'async_video_editing_create', modelId: 'seedance-2.5',
    resolution: '720p', duration: -1, prompt: '编辑', aspectRatio: 'auto' }
  expect(plan('videoProcessTool', {}, params)).toMatchObject([
    { type: 'patchNode', patch: { data: { params } } },
  ])
  expect(() => plan('videoProcessTool', {}, { taskInfo: 'running' })).toThrow('该工具不支持此参数')
})
