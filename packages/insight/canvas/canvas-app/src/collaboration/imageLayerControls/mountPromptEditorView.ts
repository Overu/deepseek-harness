import { EditorView, type DirectEditorProps } from 'prosemirror-view'

/**
 * 挂载并登记一次 EditorView。文档、插件和业务清理由调用方提供。
 * 使用容器追加模式，释放时仅销毁本次挂载的编辑 DOM。
 * @param container 原编辑器挂载点，用于承载视图创建的子节点。
 * @param props 调用方提供的 ProseMirror 配置，包含状态与输入事件。
 * @param viewRef 调用方的当前视图引用，供后续更新和清理定位实例。
 * @returns 本次挂载的视图及其同步释放函数。
 */
export function mountPromptEditorView(container: HTMLElement, props: DirectEditorProps, viewRef: { current: EditorView | null }) {
  const view = new EditorView(container, props)
  viewRef.current = view

  return {
    view,
    dispose() {
      try {
        view.destroy()
      } finally {
        // 旧实例释放时，引用可能已经由下一次挂载接管。
        if (viewRef.current === view) viewRef.current = null
      }
    },
  }
}
