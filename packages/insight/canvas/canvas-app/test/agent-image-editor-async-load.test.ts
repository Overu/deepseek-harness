// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import * as fabric from 'fabric'
import { CanvasManager } from '../legacy/src/routes/editor/core/CanvasManager'

afterEach(() => vi.restoreAllMocks())

it('does not insert an old editor image into a newly opened editor', async () => {
  let finish: (image: fabric.Image) => void = () => {}
  vi.spyOn(fabric.Image, 'fromURL').mockImplementation(() => new Promise((resolve) => { finish = resolve }))
  const manager = Object.create(CanvasManager.prototype) as CanvasManager & { canvas: object }
  manager.canvas = { editor: 'first' }
  const operation = manager.addImage('https://example.test/image.png')
  manager.canvas = { editor: 'second' }
  finish({} as fabric.Image)
  await expect(operation).rejects.toThrow('编辑器已关闭，请重新打开')
})

it('does not finish loading an old project into the next editor', async () => {
  let finish: () => void = () => {}
  const old = { loadFromJSON: vi.fn(() => new Promise<void>((resolve) => { finish = resolve })) }
  const next = { forEachObject: vi.fn() }
  const manager = Object.create(CanvasManager.prototype) as CanvasManager & { canvas: object }
  manager.canvas = old
  const operation = manager.loadFromJSON({ objects: [] })
  manager.canvas = next
  finish()
  await expect(operation).rejects.toThrow('编辑器已关闭，请重新打开')
  expect(next.forEachObject).not.toHaveBeenCalled()
})
