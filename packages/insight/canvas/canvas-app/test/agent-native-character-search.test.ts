// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ query: vi.fn(), create: vi.fn(), update: vi.fn() }))
vi.mock('@/api/tool', () => ({ queryExternalTaskResult: f.query, createExternalTask: f.create }))
vi.mock('@/store/flowStore', () => ({ syncCanvasVersionNumber: vi.fn() }))
import { useCharacterSearch } from '../legacy/src/components/canvasFlow/customNode/tool/imageLipSync/character'

it('does not start the personal character detection task in a shared view', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  function Search({ enabled }: { enabled: boolean }) {
    useCharacterSearch({ canvasId: '1', nodeId: 'node', imageUrl: 'https://example.test/a.png', mode: 'multiple', characterInfo: undefined, onUpdateCharacterInfo: f.update, enabled })
    return null
  }
  f.query.mockResolvedValue({ code: 'SUCCESS', data: { status: 'SUCCESS', result: { maskUrls: ['image'], bboxInfo: [[0, 0, 1, 1]] } } })
  try {
    await act(async () => root.render(createElement(Search, { enabled: false })))
    expect(f.query).not.toHaveBeenCalled()
    expect(f.create).not.toHaveBeenCalled()
    await act(async () => root.render(createElement(Search, { enabled: true })))
    expect(f.query).toHaveBeenCalledOnce()
    expect(f.create).not.toHaveBeenCalled()
    expect(f.update).toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals()
  }
})
