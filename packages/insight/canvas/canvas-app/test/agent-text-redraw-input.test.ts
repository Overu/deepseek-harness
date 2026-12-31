import { expect, it } from 'vitest'
import { buildOcrInput, buildTextRedrawInput } from '../src/collaboration/textRedrawInput'
import type { CanvasSnapshot } from '../src/collaboration/protocol'

function snapshot(): CanvasSnapshot {
  return { graph: { nodes: [
    { id: 'image', type: 'image', position: { x: 0, y: 0 }, data: { value: 'https://example.test/image.png' } },
    { id: 'tool', type: 'textRedrawTool', position: { x: 0, y: 0 }, data: { params: { resolution: '2K' }, ocrInfo: {
      taskId: '42', status: 'success', sourceImageUrl: 'https://example.test/image.png',
      result: { recTexts: ['旧'], editTexts: ['新'], recPolys: [[[0, 1], [2, 3]]] },
    } } },
  ], edges: [{ id: 'edge', source: 'image', target: 'tool', targetHandle: 'image_target' }] } } as CanvasSnapshot
}
it('builds the baseline OCR and redraw data from the confirmed source and edited recognition', () => {
  expect(buildOcrInput(snapshot(), 'tool')).toEqual({ imageUrlList: ['https://example.test/image.png'] })
  expect(buildTextRedrawInput(snapshot(), 'tool')).toEqual({ imageUrl: 'https://example.test/image.png', imageParams: { resolution: '2K' },
    editedOcrResult: { recTexts: ['旧'], editTexts: ['新'], recPolys: [[[0, 1], [2, 3]]] } })
})
it('rejects a changed source or ambiguous input before generation', () => {
  const changed = snapshot()
  changed.graph.nodes[0].data.value = 'https://example.test/other.png'
  expect(() => buildTextRedrawInput(changed, 'tool')).toThrow('输入图片已变化')
  changed.graph.edges.push({ ...changed.graph.edges[0], id: 'second' })
  expect(() => buildOcrInput(changed, 'tool')).toThrow('请连接一张输入图片')
})

it('keeps historical OCR readable but requires fresh recognition when its source is unknown', () => {
  const old = snapshot()
  const info = old.graph.nodes[1].data.ocrInfo
  if (info && typeof info === 'object' && !Array.isArray(info)) delete info.sourceImageUrl
  old.graph.nodes[0].data.value = 'https://example.test/new.png'
  expect(() => buildTextRedrawInput(old, 'tool')).toThrow('无法核对旧识别结果的来源')
  expect(buildOcrInput(old, 'tool')).toEqual({ imageUrlList: ['https://example.test/new.png'] })
  expect(info).toMatchObject({ result: { editTexts: ['新'] } })
})
