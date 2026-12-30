// @vitest-environment jsdom
/** Canvas exposure follows the committed tab visibility and resource. */
import type { ComponentProps } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CanvasTab } from '../src/client/CanvasTab.tsx'
import { CanvasNodeReferences } from '../src/client/canvas-node-references.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('reports visible canvases once per display and again for a different resource', () => {
  const reportPageView = vi.fn()
  const addListener = vi.spyOn(document, 'addEventListener')
  const removeListener = vi.spyOn(document, 'removeEventListener')
  const references = new CanvasNodeReferences()
  const runtimeProps = {} as PropsRuntime<'sidebar.right.pane.tab'>
  const props = (contentId: string, visible: boolean, revision = 1): ComponentProps<typeof CanvasTab> => ({
    ...runtimeProps, t: vi.fn(),
    references, referenceSessionId: 'session-1', reportPageView,
    useTabInfo: (() => ({ tab: { contentId, visible, navigation: { revision } } })) as ComponentProps<typeof CanvasTab>['useTabInfo'],
  })
  const view = render(<CanvasTab {...props('dsh-resource://canvas/2873', false)} />)
  expect(reportPageView).not.toHaveBeenCalled()
  view.rerender(<CanvasTab {...props('dsh-resource://canvas/2873', true)} />)
  expect(reportPageView).toHaveBeenCalledExactlyOnceWith({
    page_name: 'canvas', surface: 'right_tab', entry: 'unknown', target_id: '2873',
  })
  view.rerender(<CanvasTab {...props('dsh-resource://canvas/2873', true, 2)} />)
  expect(reportPageView).toHaveBeenCalledTimes(1)
  view.rerender(<CanvasTab {...props('dsh-resource://canvas/2874', true, 3)} />)
  expect(reportPageView).toHaveBeenCalledTimes(2)
  expect(reportPageView).toHaveBeenLastCalledWith({
    page_name: 'canvas', surface: 'right_tab', entry: 'unknown', target_id: '2874',
  })
  view.rerender(<CanvasTab {...props('dsh-resource://canvas/2874', false)} />)
  view.rerender(<CanvasTab {...props('dsh-resource://canvas/2874', true)} />)
  expect(reportPageView).toHaveBeenCalledTimes(3)
  view.rerender(<CanvasTab {...props('dsh-resource://canvas/invalid', true)} />)
  expect(reportPageView).toHaveBeenCalledTimes(3)
  view.unmount()
  const visibilityListeners = addListener.mock.calls.filter(([name]) => name === 'visibilitychange').map(([, listener]) => listener)
  expect(visibilityListeners.length).toBeGreaterThan(0)
  for (const listener of visibilityListeners) expect(removeListener).toHaveBeenCalledWith('visibilitychange', listener)
})
