import { describe, expect, it } from 'vitest'
import { getToolListItemsByNodeKind } from '@/components/canvasFlow/settings/toolListConfig'
import { planGraphAction } from '../src/collaboration/graphActions'
import type { ModelCatalog } from '../src/collaboration/nativeMedia'
import type { CanvasSnapshot } from '../src/collaboration/protocol'

const catalog: ModelCatalog = { modelsMap: {}, modelNodePermission: null }
function snapshot(type = 'image'): CanvasSnapshot {
  return { canvasId: '1', actorUserId: '1', ownerUserId: '1', isOwner: true, name: '', collaborationMode: 'COLLAB', writeProtocol: 'COLLAB', collaborationVersion: '9',
    permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: { nodes: [{ id: 'a', type, position: { x: 0, y: 0 }, width: 400, height: 400,
      data: { title: '原名称', params: { prompt: '之前', future: { value: 2 }, seniorParams: { pitch: 2, speed: 3 } }, titleStyle: { custom: 'keep' } } }], edges: [] },
    nodeRevisions: { a: '4' }, edgeRevisions: {} }
}

describe('native parameters over collaboration', () => {
  it.each(['image', 'video'])('checks active %s numeric controls without rewriting older values', (type) => {
    const state = snapshot(type)
    state.graph.nodes[0].data.params = { modelType: 'mode', model: 'm', scale: 3, future: true }
    const model = { value: 'm', label: 'm', params: [{ field: 'scale', label: 'scale', type: 'number', min: -1, max: 1, step: 0.25, default: 0 }] }
    const modelsMap = { [type]: [{ value: 'mode', label: 'mode', params: [model] }] }
    const plan = (cascade: Record<string, unknown>) => planGraphAction(state, { type: 'parameters', id: 'a', edits: [{ cascade }] }, { ...catalog, modelsMap })
    expect(plan({ prompt: '改提示' })).toMatchObject([{ patch: { data: { params: { scale: 3, future: true } } } }])
    expect(plan({ scale: -0.25 })).toMatchObject([{ patch: { data: { params: { scale: -0.25, future: true } } } }])
    for (const scale of [1.25, -0.1, '0']) expect(() => plan({ scale })).toThrow('步长')
  })

  it.each(['text', 'image', 'video', 'audio'])('preserves unrelated fields and uses the confirmed %s revision', (type) => {
    const state = snapshot(type)
    const operations = planGraphAction(state, { type: 'parameters', id: 'a', edits: [
      { prompt: '新提示' }, { cascade: { aspect_ratio: '16:9', count: 2 } }, { title: '新名称' }, { titleStyle: { fontWeight: 'bold' } },
    ] }, catalog)
    expect(operations).toHaveLength(1)
    expect(operations[0]).toMatchObject({ type: 'patchNode', nodeId: 'a', nodeRevision: '4', patch: { data: {
      title: '新名称', titleStyle: { custom: 'keep', fontWeight: 'bold' },
      params: { prompt: '新提示', future: { value: 2 }, seniorParams: { pitch: 2, speed: 3 }, aspect_ratio: '16:9', count: 2 },
    } }, removePaths: [] })
    expect(state.graph.nodes[0].data.title).toBe('原名称')
  })

  it.each(['text', 'image', 'video', 'audio'])('switches %s models while retaining unknown fields', (type) => {
    const state = snapshot(type)
    const model = { value: 'new', label: 'new', params: [{ field: 'quality', label: 'quality', default: 'high', choices: [{ value: 'high', label: 'high' }] }], seniorParams: [{ field: 'speed', default: 5 }] }
    const mode = { value: 'mode', label: 'mode', params: [model] }
    const modelsMap = { text: [model], image: [mode], video: [mode], audio: [mode] }
    state.graph.nodes[0].data.params = { modelType: 'mode', model: 'old', prompt: '保持', future: { nested: true }, seniorParams: { extra: 3 } }
    const [operation] = planGraphAction(state, { type: 'parameters', id: 'a', edits: [{ key: 'model', value: 'new' }] }, { ...catalog, modelsMap })
    expect(operation).toMatchObject({ patch: { data: { params: { model: 'new', prompt: '保持', future: { nested: true }, seniorParams: { extra: 3 } } } } })
  })

  it.each(['text', 'image', 'video', 'audio'])('protects %s model parameters while allowing prompt and title edits', (type) => {
    const state = snapshot(type)
    state.graph.nodes[0].data.modelParamsReadOnly = true
    for (const edit of [{ key: 'model', value: 'new' }, { key: 'seniorParams', value: { pitch: 4 } }, { cascade: { quality: 'high', prompt: 'new' } }]) {
      expect(() => planGraphAction(state, { type: 'parameters', id: 'a', edits: [edit] }, catalog)).toThrow('模型参数只读')
    }
    expect(planGraphAction(state, { type: 'parameters', id: 'a', edits: [{ prompt: 'new' }, { title: 'name' }] }, catalog))
      .toMatchObject([{ patch: { data: { title: 'name', params: { prompt: 'new' } } } }])
  })

  it('applies queued title and style changes in order', () => {
    const [operation] = planGraphAction(snapshot(), { type: 'parameters', id: 'a', edits: [
      { title: '临时名称' }, { title: '原名称' }, { titleStyle: { fontSize: '20px' } }, { titleStyle: { fontWeight: 'bold' } },
    ] }, catalog)
    expect(operation).toMatchObject({ patch: { data: { titleStyle: { custom: 'keep', fontSize: '20px', fontWeight: 'bold' } } } })
    if (operation.type !== 'patchNode') throw new Error('wrong operation')
    expect(operation.patch?.data).not.toHaveProperty('title')
  })

  it('saves storyboard script mode and prompt while rejecting unknown modes', () => {
    const state = snapshot('storyboardTool')
    state.graph.nodes[0].data.params = { mode: 'custom', prompt: '旧提示', future: 'keep' }
    expect(planGraphAction(state, { type: 'parameters', id: 'a', edits: [{ tool: { mode: 'gen_script', prompt: '新提示' } }] }, catalog))
      .toMatchObject([{ patch: { data: { params: { mode: 'gen_script', prompt: '新提示' } } } }])
    expect(() => planGraphAction(state, { type: 'parameters', id: 'a', edits: [{ tool: { mode: 'unknown' } }] }, catalog)).toThrow('分镜模式无效')
  })

  it('merges audio structured parameters rather than losing sibling settings', () => {
    const [operation] = planGraphAction(snapshot('audio'), { type: 'parameters', id: 'a', edits: [{ key: 'seniorParams', value: { speed: 4 } }] }, catalog)
    expect(operation).toMatchObject({ patch: { data: { params: { seniorParams: { pitch: 2, speed: 4 } } } } })
  })

  it('rejects protected, running, missing-revision and invalid parameter changes', () => {
    for (const change of ['protected', 'running', 'revision', 'nonjson', 'upload'] as const) {
      const state = snapshot()
      if (change === 'protected') state.graph.nodes[0].editable = false
      if (change === 'running') state.graph.nodes[0].data.taskInfo = { status: 'running' }
      if (change === 'revision') delete state.nodeRevisions.a
      if (change === 'upload') state.graph.nodes[0].data.type = 'upload'
      expect(() => planGraphAction(state, { type: 'parameters', id: 'a', edits: [
        change === 'nonjson' ? { key: 'value', value: Number.NaN } : { prompt: '修改' },
      ] }, catalog)).toThrow()
    }
  })

  it('allows titles on uploaded media without touching its content or parameters', () => {
    const state = snapshot(); state.graph.nodes[0].data.type = 'upload'
    expect(planGraphAction(state, { type: 'parameters', id: 'a', edits: [{ title: '素材名称' }] }, catalog)).toEqual([
      { type: 'patchNode', nodeId: 'a', nodeRevision: '4', patch: { data: { title: '素材名称' } }, removePaths: [] },
    ])
  })

  for (const kind of ['image', 'video', 'audio']) {
    const shortcuts = getToolListItemsByNodeKind(kind).filter(item => item.type !== 'gridCrop')
    it.each(shortcuts.map(item => item.type))(`connects the ${kind} shortcut %s to compatible ports`, (nodeType) => {
      const operations = planGraphAction(snapshot(kind), { type: 'createTool', nodeType, sourceId: 'a', position: { x: 450, y: 0 } }, catalog)
      expect(operations).toMatchObject([{ type: 'createNode', nodeType }, { type: 'createEdge', sourceNodeId: 'a', sourceHandle: kind + '_source' }])
    })
  }

  it('creates a connected storyboard atomically and uses video-understanding mode', () => {
    const state = snapshot('video')
    const operations = planGraphAction(state, { type: 'createTool', nodeType: 'storyboardTool', sourceId: 'a', position: { x: 450, y: 0 } }, catalog)
    expect(operations).toHaveLength(2)
    expect(operations[0]).toMatchObject({ type: 'createNode', nodeType: 'storyboardTool', data: { params: { mode: 'video_understand' } } })
    expect(operations[1]).toMatchObject({ type: 'createEdge', sourceNodeId: 'a', sourceHandle: 'video_source', targetHandle: 'video_target' })
    if (operations[0].type !== 'createNode' || operations[1].type !== 'createEdge') throw new Error('wrong operations')
    expect(operations[1].targetNodeId).toBe(operations[0].nodeId)
  })
})
