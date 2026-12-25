// @vitest-environment jsdom
import { act, createElement, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import hooks from '../legacy/src/components/canvasFlow/hooks'
import type { CollaborationView } from '../src/collaboration/view'
import { importCanvasFiles } from '../src/collaboration/importMedia'
import { nodeClipboardMarker } from '../src/collaboration/historyControls'

vi.mock('../src/collaboration/importMedia', () => ({ importCanvasFiles: vi.fn() }))

function ReadOnlyCanvas() {
  hooks.useKeyboardShortcuts(useRef(null), null, {}, () => {}, true)
  return createElement('div', null,
    createElement('div', { 'data-collaboration-draft': true }, createElement('div', { contentEditable: true, className: 'ProseMirror' })),
    createElement('div', { tabIndex: 0, 'data-canvas-surface': true }))
}

it('permits native editing and paste in the collaborative draft while blocking canvas mutations', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(ReadOnlyCanvas)))
    const draft = container.querySelector('.ProseMirror')!
    const canvas = container.querySelector('[data-canvas-surface]')!
    const key = () => new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
    const paste = () => new Event('paste', { bubbles: true, cancelable: true })
    expect(draft.dispatchEvent(key())).toBe(true)
    expect(draft.dispatchEvent(paste())).toBe(true)
    expect(canvas.dispatchEvent(key())).toBe(false)
    expect(canvas.dispatchEvent(paste())).toBe(false)
  } finally {
    await act(async () => root.unmount()); container.remove()
  }
})

it('routes native drops, file paste and plain text to the collaborative graph once, outside editors and dialogs', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const apply = vi.fn()
  const view = Object.assign(Object.create(null), {
    getState: () => ({ canEdit: true }), graph: { version: () => '25', apply },
  }) as CollaborationView
  function Surface() {
    const flow = useRef({ screenToFlowPosition: ({ x, y }: { x: number; y: number }) => ({ x: x + 1, y: y + 2 }) })
    hooks.useKeyboardShortcuts(flow, null, {}, () => {}, true, undefined, view)
    const { handleDrop } = hooks.useDragAndDrop({}, flow, true, undefined, view)
    return createElement('div', { onDrop: handleDrop }, createElement('textarea'), createElement('div', { role: 'dialog' }))
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const file = new File(['image'], 'sample.png', { type: 'image/png' })
  const paste = (value: string, files: File[] = []) => Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
    clipboardData: { files, getData: () => value },
  })
  const drop = () => Object.assign(new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 5, clientY: 6 }), {
    dataTransfer: { files: [file] },
  })
  try {
    await act(async () => root.render(createElement(Surface)))
    const surface = container.firstElementChild!
    surface.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 10, clientY: 20 }))
    expect(surface.querySelector('textarea')!.dispatchEvent(paste('draft'))).toBe(true)
    surface.querySelector('[role="dialog"]')!.dispatchEvent(drop())
    surface.dispatchEvent(paste(nodeClipboardMarker))
    expect(apply).not.toHaveBeenCalled()
    expect(importCanvasFiles).not.toHaveBeenCalled()
    surface.dispatchEvent(drop())
    surface.dispatchEvent(paste('ignored', [file]))
    expect(importCanvasFiles).toHaveBeenCalledTimes(2)
    expect(importCanvasFiles).toHaveBeenNthCalledWith(1, view, [file], { x: 6, y: 8 }, expect.any(Function))
    expect(importCanvasFiles).toHaveBeenNthCalledWith(2, view, [file], { x: 11, y: 22 }, expect.any(Function))
    expect(surface.dispatchEvent(paste('pasted'))).toBe(false)
    expect(apply).toHaveBeenCalledExactlyOnceWith({
      type: 'create', nodeType: 'text', position: { x: 11, y: 22 }, content: { type: 'text', value: 'pasted' },
    }, '25')
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
