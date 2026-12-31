// @vitest-environment jsdom

import { describe, expect, it } from 'vitest'
import { buildImageLayerInput, imageLayerDocument, matchesLayerInput } from '../src/collaboration/imageLayerInput'
import type { CanvasSnapshot, JsonObject } from '../src/collaboration/protocol'

function snapshot(layer: JsonObject): CanvasSnapshot {
  return { graph: { nodes: [
    { id: 'img', type: 'image', position: { x: 0, y: 0 }, data: { value: 'https://example.test/source.png' } },
    { id: 'tool', type: 'imageLayoutTool', position: { x: 2, y: 3 }, data: { params: { layerPrompt: layer } } },
  ], edges: [{ id: 'edge', source: 'img', target: 'tool', sourceHandle: 'image_source', targetHandle: 'image_target' }] },
  nodeRevisions: { img: '1', tool: '2' }, edgeRevisions: { edge: '3' } } as CanvasSnapshot
}
const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '主体' }] }] }
const layer = { version: 1, sourceImage: 'https://example.test/source.png', inputSourceImage: 'https://example.test/source.png',
  inputNodeId: 'img', inputEdgeId: 'edge', maxShortSide: 4320, sourcePreparation: { status: 'ready', width: 1200, height: 800 }, doc }

describe('shared prompt layering', () => {
  it('uses the baseline task data and leaves child creation to the confirmed submission', () => {
    expect(buildImageLayerInput(snapshot(layer), 'tool')).toEqual({ layerDeliveryVersion: 1, modelId: 'decompose-1.0-flash', mode: 'PROMPT_LAYERING',
      imageUrlList: ['https://example.test/source.png'], resolution: '1K', imageParam: { shortside: 800, numLayers: 8 }, prompt: '主体' })
  })
  it('uses a prepared resized image only while the original input is still bound', () => {
    const resized = { ...layer, sourceImage: 'https://example.test/scaled.png',
      sourcePreparation: { status: 'ready', width: 4320, height: 5184 } }
    expect(buildImageLayerInput(snapshot(resized), 'tool')).toMatchObject({
      imageUrlList: ['https://example.test/scaled.png'], resolution: '4K', imageParam: { shortside: 4320 },
    })
    const changed = snapshot(resized)
    changed.graph.nodes[0].data.value = 'https://example.test/replaced.png'
    expect(() => buildImageLayerInput(changed, 'tool')).toThrow('输入图片或连接已变化')
  })
  it('accepts an existing baseline document without the later edge identity field', () => {
    const { inputEdgeId: _edge, ...legacy } = layer
    expect(buildImageLayerInput(snapshot(legacy), 'tool').prompt).toBe('主体')
  })
  it('rejects changed inputs, multiple images, unsupported dimensions and malformed documents', () => {
    const changed = snapshot(layer)
    changed.graph.edges[0].id = 'new'
    expect(() => buildImageLayerInput(changed, 'tool')).toThrow('输入图片或连接已变化')
    const multiple = snapshot(layer)
    multiple.graph.edges.push({ ...multiple.graph.edges[0], id: 'other' })
    expect(() => buildImageLayerInput(multiple, 'tool')).toThrow('请连接一张输入图片')
    expect(() => buildImageLayerInput(snapshot({ ...layer, sourcePreparation: { status: 'ready', width: 5000, height: 5000 } }), 'tool')).toThrow('超出')
    expect(() => buildImageLayerInput(snapshot({ ...layer, doc: { type: 'doc', content: [{ type: 'unsupported' }] } }), 'tool')).toThrow('无法编辑')
  })
  it('retains unknown document fields rather than silently dropping them', () => {
    expect(imageLayerDocument({ ...doc, future: 1 })).toBeUndefined()
  })
  it('fences old file replacement and connection markers', () => {
    expect(matchesLayerInput({ ...layer, inputConnectionId: 'first' }, 'img', 'edge', layer.sourceImage, 'second')).toBe(false)
    expect(matchesLayerInput({ ...layer, inputFileChangeId: 'one' }, 'img', 'edge', layer.sourceImage, undefined, 'two')).toBe(false)
  })
})
