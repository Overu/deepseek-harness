// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import RichTextEditor from '../legacy/src/components/canvasFlow/components/richText/RichTextEditor'
import { htmlToMarkdown, markdownToHtml } from '../legacy/src/components/canvasFlow/components/richText/markdown'
import TextNodeToolbar from '../legacy/src/components/canvasFlow/customNode/text/TextNodeToolbar'

it('applies remote updates without emitting changes and clears obsolete undo history', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  let editor: Editor | null = null
  const changed = vi.fn()
  const onEditorReady = (value: Editor | null) => { editor = value }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const render = (value: string, editable: boolean) => root.render(createElement(RichTextEditor, {
    value, editable, autoFocus: false, onChange: changed, onEditorReady,
  }))
  try {
    await act(async () => render('原始内容', false))
    await vi.waitFor(() => expect(editor).not.toBeNull())
    const current = () => editor!
    expect(current().isEditable).toBe(false)
    expect(changed).not.toHaveBeenCalled()
    await act(async () => render('原始内容', true))
    expect(current().isEditable).toBe(true)
    expect(changed).not.toHaveBeenCalled()
    await act(async () => { current().commands.insertContent('本地修改') })
    expect(changed).toHaveBeenCalledOnce()
    await act(async () => render('远端内容', false))
    expect(current().getText()).toBe('远端内容')
    expect(changed).toHaveBeenCalledOnce()
    await act(async () => render('远端内容', true))
    await act(async () => { current().commands.undo() })
    expect(current().getText()).toBe('远端内容')
    expect(changed).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

it('preserves aligned Markdown tables through the baseline conversion', () => {
  const original = '| 名称 | 数量 |\n| :--- | ---: |\n| 产品 | 2 |'
  const html = markdownToHtml(original)
  expect(html).toContain('<table>')
  expect(html).toContain('align="right"')
  const markdown = htmlToMarkdown(html)
  expect(markdown).toContain('产品')
  expect(markdown).toMatch(/-{3,}:/)
})

it('copies the editor selection as Markdown and pastes Markdown into rich text', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  let editor: Editor | null = null
  const onEditorReady = (value: Editor | null) => { editor = value }
  const changed = vi.fn()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(createElement(RichTextEditor, { value: '原始内容', autoFocus: false, onChange: changed, onEditorReady })))
    await vi.waitFor(() => expect(editor).not.toBeNull())
    const current = editor!
    await act(async () => { current.commands.selectAll() })
    const serializer = current.view.props.clipboardTextSerializer!
    expect(serializer(current.state.selection.content(), current.view)).toContain('原始内容')
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) => type === 'text/plain' ? '**加粗**' : '' } })
    const paste = current.view.props.handlePaste!
    await act(async () => { paste(current.view, event as ClipboardEvent, current.state.selection.content()) })
    expect(current.getHTML()).toContain('<strong>加粗</strong>')
    expect(changed).toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

it('exposes labels for formatting and modal controls', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div')
  document.body.append(container)
  const visibleRoot = createRoot(container)
  const action = vi.fn()
  try {
    await act(async () => visibleRoot.render(createElement(TextNodeToolbar, { editor: null, onOpenModal: action })))
    expect(container.querySelector('[aria-label="一级标题"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="放大编辑"]')).not.toBeNull()
    await act(async () => visibleRoot.render(createElement(TextNodeToolbar, { editor: null, mode: 'modal', onCopyContent: action, onCloseModal: action })))
    expect(container.querySelector('[aria-label="复制内容"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="关闭"]')).not.toBeNull()
  } finally {
    await act(async () => visibleRoot.unmount())
    container.remove()
  }
})
