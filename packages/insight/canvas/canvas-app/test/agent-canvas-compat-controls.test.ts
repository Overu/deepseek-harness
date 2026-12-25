// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import NumberSlider from '@/components/canvasFlow/components/promptControl/NumberSliderControl'
import Card from '@/components/canvasFlow/customNode/card'
import { CanvasCardRenderersContext, isCanvasCardType } from '@/components/canvasFlow/customNode/card/renderer'

vi.mock('../src/canvas-service-binding', () => ({ getCanvasViewBinding: () => ({ collaboration: {}, createEditorDebounce: () => Object.assign(vi.fn(), { cancel: vi.fn(), flush: vi.fn() }) }) }))
vi.mock('@xyflow/react', () => ({ Handle: () => null, Position: { Right: 'right' } }))
vi.mock('@/components/ui/slider', () => ({ Slider: ({ onValueChange }: { onValueChange(value: number[]): void }) =>
  createElement('button', { onClick: () => { onValueChange([-0.51]); onValueChange([0]) } }, 'drag') }))

it('sends the last slider position when a drag returns to its start before a shared save', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  const change = vi.fn()
  try {
    await act(async () => root.render(createElement(NumberSlider, { label: 'scale', min: -1, max: 1, step: 0.25, value: 0, onChange: change })))
    expect(change).not.toHaveBeenCalled()
    await act(async () => container.querySelector('button')!.click())
    expect(change.mock.calls).toEqual([[-0.5], [0]])
    expect(container.querySelector('input')!.value).toBe('0')
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals() }
})

it.each(['card', 'readOnlyForm'])('renders %s as read-only and falls back to plain text for unknown views', async (type) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  const known = vi.fn(({ readOnly }: { readOnly: boolean }) => createElement('output', null, String(readOnly)))
  const render = (viewKey: string) => root.render(createElement(CanvasCardRenderersContext.Provider, { value: { known } },
    createElement(Card, { id: 'old', type, data: { title: 'title', value: '<b>old text</b>', params: { viewKey } },
      isConnectable: false, dragging: false, draggable: false, deletable: false, selectable: false,
      selected: false, zIndex: 0, positionAbsoluteX: 0, positionAbsoluteY: 0 })))
  try {
    expect(isCanvasCardType(type)).toBe(true)
    await act(async () => render('known'))
    expect(known.mock.calls[0][0]).toMatchObject({ id: 'old', readOnly: true })
    await act(async () => render('constructor'))
    expect(container.textContent).toContain('<b>old text</b>')
    expect(container.querySelector('input,textarea,b')).toBeNull()
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals() }
})
