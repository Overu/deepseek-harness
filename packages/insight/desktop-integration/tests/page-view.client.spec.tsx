// @vitest-environment jsdom
/** Shared display observations retain one identity per open surface. */
import { StrictMode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { usePageView, type InsightPageView } from '../src/client/page-view.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const view: InsightPageView = { page_name: 'skill_detail', surface: 'dialog', entry: 'skill_center', target_id: 'pdf' }

function Display(props: { report?: (value: InsightPageView) => void; view?: InsightPageView; identity?: string }) {
  usePageView(props.report, props.view, props.identity)
  return null
}

it('ignores StrictMode and attribute refreshes but observes new objects and reopened surfaces', () => {
  const report = vi.fn()
  const shown = render(<StrictMode><Display report={report} view={view} /></StrictMode>)
  expect(report).toHaveBeenCalledExactlyOnceWith(view)
  shown.rerender(<StrictMode><Display report={report} view={{ ...view, source: 'official' }} /></StrictMode>)
  expect(report).toHaveBeenCalledTimes(1)
  shown.rerender(<StrictMode><Display report={report} view={{ ...view, target_id: 'slides' }} /></StrictMode>)
  expect(report).toHaveBeenCalledTimes(2)
  shown.rerender(<StrictMode><Display report={report} /></StrictMode>)
  shown.rerender(<StrictMode><Display report={report} view={view} /></StrictMode>)
  expect(report).toHaveBeenCalledTimes(3)
})

it('defers a hidden document and uses its latest attributes and callback without repeating on foreground', () => {
  let hidden = true
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  const original = vi.fn(), latest = vi.fn()
  const picker: InsightPageView = { page_name: 'skill_picker', surface: 'menu', entry: 'composer' }
  const shown = render(<Display report={original} view={picker} />)
  expect(original).not.toHaveBeenCalled()
  shown.rerender(<Display report={latest} view={{ ...picker, option_count: 7 }} />)
  act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')) })
  expect(latest).toHaveBeenCalledExactlyOnceWith({ ...picker, option_count: 7 })
  act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')) })
  act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')) })
  expect(latest).toHaveBeenCalledTimes(1)
  expect(original).not.toHaveBeenCalled()
})

it('does not report a surface closed in the background or after disposal', () => {
  let hidden = true
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  const report = vi.fn()
  const shown = render(<Display report={report} view={view} />)
  shown.rerender(<Display report={report} />)
  act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')) })
  expect(report).not.toHaveBeenCalled()
  shown.rerender(<Display report={report} view={view} />)
  expect(report).toHaveBeenCalledTimes(1)
  shown.unmount()
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(report).toHaveBeenCalledTimes(1)
})

it('uses private object identities without exporting them and does not replay unavailable collection', () => {
  const report = vi.fn()
  const custom: InsightPageView = { page_name: 'skill_detail', surface: 'dialog', source: 'account' }
  const shown = render(<Display view={custom} identity="private-first" />)
  shown.rerender(<Display report={report} view={custom} identity="private-first" />)
  expect(report).not.toHaveBeenCalled()
  shown.rerender(<Display report={report} view={custom} identity="private-second" />)
  expect(report).toHaveBeenCalledExactlyOnceWith(custom)
})
