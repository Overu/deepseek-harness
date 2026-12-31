// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { pictureDraft, pictureDraftKey, type PictureDraftScope } from '../src/collaboration/pictureDraft'
import { FabricImage } from 'fabric'
import { InpaintEngine } from '@/routes/editor/core/InpaintEngine'
import { ExtensionEngine } from '@/routes/editor/core/ExtensionEngine'

const scope: PictureDraftScope = { environment: 'test', actorUserId: '11', canvasId: '12', inputKey: 'edge:3' }

beforeEach(() => localStorage.clear())

describe('local picture editor drafts', () => {
  it('restores only the same actor, canvas, node, input version and source', () => {
    const key = pictureDraftKey(scope, 'n', 'inpaint', 'https://example.test/a')
    pictureDraft(localStorage, key).write('mask-data')
    expect(pictureDraft(localStorage, key).read()).toBe('mask-data')
    for (const other of [
      pictureDraftKey({ ...scope, environment: 'prod' }, 'n', 'inpaint', 'https://example.test/a'),
      pictureDraftKey({ ...scope, actorUserId: '22' }, 'n', 'inpaint', 'https://example.test/a'),
      pictureDraftKey({ ...scope, canvasId: '13' }, 'n', 'inpaint', 'https://example.test/a'),
      pictureDraftKey({ ...scope, inputKey: 'edge:4' }, 'n', 'inpaint', 'https://example.test/a'),
      pictureDraftKey(scope, 'other', 'inpaint', 'https://example.test/a'),
      pictureDraftKey(scope, 'n', 'extension', 'https://example.test/a'),
      pictureDraftKey(scope, 'n', 'inpaint', 'https://example.test/b'),
    ]) expect(pictureDraft(localStorage, other).read()).toBeUndefined()
    pictureDraft(localStorage, key).clear()
    expect(pictureDraft(localStorage, key).read()).toBeUndefined()
  })

  it('reports storage errors to the editor', () => {
    const blocked = { getItem: () => { throw new Error('unavailable') }, setItem: () => { throw new Error('full') } } as Storage
    const draft = pictureDraft(blocked, 'key')
    expect(() => draft.read()).toThrow('unavailable')
    expect(() => draft.write('mask')).toThrow('full')
  })

  it('restores extension placement relative to the current image scale', () => {
    const engine = new ExtensionEngine()
    const set = vi.fn(), setCoords = vi.fn(), requestRenderAll = vi.fn()
    engine.canvas = Object.assign(Object.create(null), { requestRenderAll })
    engine.image = Object.assign(Object.create(null), { left: 100, top: 50, getScaledWidth: () => 400, getScaledHeight: () => 200 })
    engine.mask = Object.assign(Object.create(null), {
      width: 100,
      height: 100,
      set,
      setCoords,
      getScaledWidth: () => 600,
      getScaledHeight: () => 400,
    })
    expect(
      engine.restoreResult({
        canvasSize: { width: 300, height: 200 },
        imageLayout: [{ left: 50, top: 50, width: 200, height: 100 }],
      }),
    ).toBe(true)
    expect(set).toHaveBeenCalledWith({ left: 0, top: -50, scaleX: 6, scaleY: 4 })
    expect(setCoords).toHaveBeenCalledOnce()
    expect(
      engine.restoreResult({
        canvasSize: { width: 100, height: 100 },
        imageLayout: [{ left: -1, top: 0, width: 200, height: 100 }],
      }),
    ).toBe(false)
  })
})

it.each([ExtensionEngine, InpaintEngine])('loads a display-only background without requesting pixel access and drops a late result after close', async (Engine) => {
  const engine = new Engine()
  engine.canvas = Object.assign(Object.create(null), { add: vi.fn() })
  const dispose = vi.fn()
  const load = vi.spyOn(FabricImage, 'fromURL').mockResolvedValue(Object.assign(Object.create(null), { dispose }))
  try {
    const pending = engine.loadImage('https://example.test/preview.png')
    engine.canvas = null
    await pending
    expect(load).toHaveBeenCalledExactlyOnceWith('https://example.test/preview.png')
    expect(dispose).toHaveBeenCalledOnce()
  } finally { load.mockRestore() }
})
