import React, { useEffect, useRef, useState } from 'react'
import { useEditor, EditorContent, type Editor } from '@tiptap/react';
import { TableKit } from '@tiptap/extension-table'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { StarterKit } from '@tiptap/starter-kit';
import { DOMParser as ProseMirrorDOMParser, DOMSerializer, Slice } from '@tiptap/pm/model'
import { markdownToHtml, htmlToMarkdown, isMarkdownText, hasSemanticHtml } from './markdown';
import { usePreventWheelZoom } from '@/hooks/usePreventWheelZoom';
import styles from './index.module.less';
import { cn } from '@/lib/utils';

const MarkdownTableKit = TableKit.extend({
  addGlobalAttributes() {
    return [{ types: ['tableHeader', 'tableCell'], attributes: { align: { default: null } } }]
  },
})

export interface TextEditorPosition {
  anchor: number
  head: number
  scrollTop: number
}

interface RichTextEditorProps {
  value: string;
  onChange: (markdown: string) => void;
  onBlur?: () => void;
  onFocus?: () => void;
  onEditorReady?: (editor: Editor | null) => void;
  onDoubleClick?: () => void
  autoFocus?: boolean;
  initialFocus?: 'start' | 'end'
  initialPosition?: TextEditorPosition
  positionRef?: React.MutableRefObject<TextEditorPosition | null>
  /** false 时只读展示（与编辑态共用 ProseMirror 排版，避免 Viewer 长行不折行） */
  editable?: boolean
  scrollable?: boolean
  className?: string;
  placeholder?: string;
}

export const RichTextEditor: React.FC<RichTextEditorProps> = ({
  value,
  onChange,
  onBlur,
  onFocus,
  onEditorReady,
  onDoubleClick,
  autoFocus = true,
  initialFocus = 'end',
  initialPosition,
  positionRef,
  editable = true,
  scrollable = editable,
  className,
  placeholder = '请输入内容...',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [initialHtml] = useState(() => markdownToHtml(value || ''))
  const initialPositionRef = useRef(initialPosition)
  const restoredEditorRef = useRef<Editor | null>(null)
  const focusPositionRef = useRef<number | null>(null)
  const lastMarkdownRef = useRef(value || '');
  const onBlurRef = useRef(onBlur);
  const onFocusRef = useRef(onFocus);
  const onChangeRef = useRef(onChange);
  /** 容器内 pointer（含滚动条）按下时抑制 blur，避免拖滚动条退出编辑 */
  const suppressBlurRef = useRef(false)

  useEffect(() => {
    onBlurRef.current = onBlur;
  }, [onBlur]);

  useEffect(() => {
    onFocusRef.current = onFocus;
  }, [onFocus]);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  usePreventWheelZoom(containerRef);

  const recordPosition = (currentEditor: Editor) => {
    if (!positionRef || currentEditor.isDestroyed) return
    const { anchor, head } = currentEditor.state.selection
    positionRef.current = { anchor, head, scrollTop: containerRef.current?.scrollTop ?? 0 }
  }

  const editor = useEditor({
    extensions: [
      MarkdownTableKit,
      StarterKit.configure({
        heading: {
          levels: [1, 2, 3],
        },
        bulletList: {
          HTMLAttributes: {
            class: 'list-disc pl-5 my-1',
          },
        },
        orderedList: {
          HTMLAttributes: {
            class: 'list-decimal pl-5 my-1',
          },
        },
      }),
    ],
    content: initialHtml,
    parseOptions: { preserveWhitespace: true },
    editable,
    autofocus: !positionRef && autoFocus && editable ? initialFocus : false,
    editorProps: {
      attributes: {
        class: cn('outline-none min-h-full w-full max-w-full break-words', styles.richTextContent),
        'data-placeholder': placeholder,
      },
      clipboardTextSerializer: (slice, view) => {
        try {
          const schema = view.state.schema;
          const domSerializer = DOMSerializer.fromSchema(schema);
          const domFragment = domSerializer.serializeFragment(slice.content);
          const tempDiv = document.createElement('div');
          tempDiv.appendChild(domFragment);
          return htmlToMarkdown(tempDiv.innerHTML);
        } catch {
          return '';
        }
      },
      handleKeyDown: (_view, event) => {
        // 阻止按键冒泡到画布，防止触发画布全局快捷键（如 Backspace/Delete 删节点，空格拖动画布等）
        event.stopPropagation();
        return false;
      },
      handlePaste: (view, event) => {
        const htmlData = event.clipboardData?.getData('text/html');
        const text = event.clipboardData?.getData('text/plain');

        // 场景 1: 如果剪贴板不包含语义化富文本 HTML（例如从纯文本/IDE 复制），但具有 Markdown 语法特征，则解析为 Markdown 富文本
        if (!hasSemanticHtml(htmlData || '') && text && isMarkdownText(text)) {
          event.preventDefault();
          const html = markdownToHtml(text);
          try {
            const pmParser = ProseMirrorDOMParser.fromSchema(view.state.schema);
            const domNode = new window.DOMParser().parseFromString(html, 'text/html');
            const content = pmParser.parse(domNode.body, { preserveWhitespace: true }).content
            const slice = Slice.maxOpen(content, false)
            const tr = view.state.tr.replaceSelection(slice);
            view.dispatch(tr);
            return true;
          } catch (e) {
            console.error('Failed to parse pasted markdown slice', e);
          }
        }
        // 场景 2: 如果剪贴板包含语义化 HTML（如网页/飞书/Word 复制的富文本），TipTap 默认 paste 会自动保留并解析对应富文本节点
        return false;
      },
    },
    onUpdate: ({ editor: currentEditor }) => {
      const html = currentEditor.getHTML();
      const markdown = htmlToMarkdown(html);
      lastMarkdownRef.current = markdown;
      onChangeRef.current(markdown);
      recordPosition(currentEditor)
    },
    onSelectionUpdate: ({ editor: currentEditor }) => recordPosition(currentEditor),
    onFocus: () => {
      onFocusRef.current?.();
    },
    onBlur: ({ editor: currentEditor }) => {
      // 延后判断：点击滚动条会先 blur，此时 suppressBlurRef 已为 true
      requestAnimationFrame(() => {
        if (currentEditor.isDestroyed || suppressBlurRef.current) return
        onBlurRef.current?.()
      })
    },
  });

  // 同步外部传入的 value（避免内部输入时循环重置光标）
  useEffect(() => {
    if (!editor) return;

    if (value !== lastMarkdownRef.current) {
      lastMarkdownRef.current = value || '';
      const newHtml = markdownToHtml(value || '');
      if (editor.getHTML() !== newHtml) {
        editor.commands.setContent(newHtml, { emitUpdate: false, parseOptions: { preserveWhitespace: true } })
        // A replacement from another author must not be recoverable through local undo.
        editor.view.updateState(EditorState.create({
          doc: editor.state.doc,
          selection: editor.state.selection,
          plugins: editor.state.plugins,
        }))
      }
    }
  }, [value, editor]);

  // 将 editor 实例回传给父级工具栏
  useEffect(() => {
    onEditorReady?.(editor);
    return () => {
      onEditorReady?.(null);
    };
  }, [editor, onEditorReady]);

  // 只读 / 编辑态切换：同步 editable，进入编辑时聚焦
  useEffect(() => {
    if (!editor) return
    editor.setEditable(editable, false)
    if (!editable || !autoFocus) return
    if (positionRef) {
      if (restoredEditorRef.current === editor) return
      const saved = initialPositionRef.current
      const doc = editor.state.doc
      const clamp = (position: number) => Math.max(0, Math.min(position, doc.content.size))
      const selection = saved
        ? TextSelection.between(doc.resolve(clamp(saved.anchor)), doc.resolve(clamp(saved.head)))
        : TextSelection.atStart(doc)
      editor.view.dispatch(editor.state.tr.setSelection(selection))
      editor.view.focus()
      restoredEditorRef.current = editor
      const restoreScroll = () => {
        if (!containerRef.current || editor.isDestroyed) return
        containerRef.current.scrollTop = saved?.scrollTop ?? 0
        recordPosition(editor)
      }
      restoreScroll()
      const frame = requestAnimationFrame(restoreScroll)
      return () => {
        cancelAnimationFrame(frame)
        if (restoredEditorRef.current === editor) restoredEditorRef.current = null
      }
    }
    editor.commands.focus(focusPositionRef.current ?? initialFocus)
    focusPositionRef.current = null
  }, [editor, editable, autoFocus, initialFocus, positionRef])

  useEffect(() => {
    if (!scrollable && containerRef.current) containerRef.current.scrollTop = 0
  }, [scrollable])

  return (
    <div
      ref={containerRef}
      className={cn(
        'w-full h-full max-w-full min-w-0 [contain:inline-size] box-border p-4 overflow-x-hidden',
        scrollable ? 'overflow-y-auto overscroll-y-contain nowheel' : 'overflow-y-hidden',
        editable ? 'nodrag select-text cursor-text' : 'select-none cursor-pointer',
        styles.textNodeTextarea,
        className,
      )}
      onScroll={() => {
        if (editor) recordPosition(editor)
      }}
      onPointerDown={() => {
        if (editable) suppressBlurRef.current = true
      }}
      onPointerUp={() => {
        // 下一帧再清：先让 blur 的 rAF 读到 suppress；若因拖滚动条失焦则拉回，避免无法再靠 blur 退出编辑
        requestAnimationFrame(() => {
          const shouldRestore = suppressBlurRef.current
          suppressBlurRef.current = false
          if (shouldRestore && editor?.isEditable && !editor.isFocused) {
            editor.commands.focus(undefined, { scrollIntoView: false })
          }
        })
      }}
      onPointerCancel={() => {
        suppressBlurRef.current = false
      }}
      onDoubleClick={(event) => {
        if (editable) return
        focusPositionRef.current = editor?.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null
        onDoubleClick?.()
      }}
    >
      <EditorContent editor={editor} className='w-full max-w-full min-w-0 h-full' />
    </div>
  );
};

export default RichTextEditor;
