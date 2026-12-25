import { Plugin } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'

/**
 * 构建分层编辑器使用的参数化占位插件，通用字符串编辑器保留自身历史插件，不依赖本工厂。
 * 提示使用编辑器装饰层渲染，保存与建单文档都不包含提示文字。
 * @param getPlaceholderText 读取当前提示文案的函数。
 * @param afterInlineTokens 允许在只有行内标签时跟随最后一个标签渲染。默认为 false。
 * @returns 仅包含装饰的 ProseMirror 插件；默认提示空文档，启用扩展时也提示只有标签的文档。
 */
export function createPromptPlaceholderPlugin(getPlaceholderText: () => string, afterInlineTokens = false): Plugin {
  return new Plugin({
    props: {
      decorations({ doc }) {
        const text = getPlaceholderText()
        if (!text.trim()) return null

        const first = doc.firstChild
        if (doc.childCount === 1 && first?.isTextblock && first.content.size === 0) {
          return DecorationSet.create(doc, [Decoration.node(0, first.nodeSize, { 'data-placeholder': text, style: 'opacity: 0.45; font-size: 14px' })])
        }
        if (!afterInlineTokens || doc.textContent.replace(/[\s\u200b]/g, '')) return null

        let tokenEnd: number | undefined
        doc.descendants((node, position) => {
          if (node.isInline && node.isAtom && !node.isText) tokenEnd = position + node.nodeSize
        })
        if (tokenEnd === undefined) return null

        return DecorationSet.create(doc, [
          Decoration.widget(
            tokenEnd,
            () => {
              const hint = document.createElement('span')
              hint.dataset.promptPlaceholder = ''
              hint.className = 'pointer-events-none text-sm text-muted-foreground opacity-45'
              hint.contentEditable = 'false'
              hint.textContent = text
              return hint
            },
            { key: text, side: 1 },
          ),
        ])
      },
    },
  })
}
