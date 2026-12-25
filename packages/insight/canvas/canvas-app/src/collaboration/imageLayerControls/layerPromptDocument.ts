import { closeHistory } from 'prosemirror-history'
import { Schema, type Node as ProseMirrorNode } from 'prosemirror-model'
import { Selection, TextSelection, type EditorState, type Transaction } from 'prosemirror-state'
import { getLayerRegions, isLayerRegionRect, type LayerPromptDoc, type LayerRegionRect } from './imageLayoutParams'

// 选区坐标和文本都由分层编辑器历史管理，公共提示词编辑器的字符串协议不参与。
export const layerPromptSchema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'inline*', parseDOM: [{ tag: 'p' }], toDOM: () => ['p', 0] },
    text: { group: 'inline' },
    layerRegion: {
      group: 'inline',
      inline: true,
      atom: true,
      attrs: { id: {}, rect: { default: null } },
      parseDOM: [{ tag: 'span[data-layer-region-token]', getAttrs: element => ({ id: element.getAttribute('data-layer-region-token') }) }],
      toDOM: node => ['span', { 'data-layer-region-token': node.attrs.id }, '选区'],
    },
  },
})

/** 严格解析运行期文档；只有编辑器初始化调用方可以决定是否使用空白兼容值。 */
export function parseLayerPromptDoc(doc: LayerPromptDoc): ProseMirrorNode | undefined {
  try {
    const parsed = layerPromptSchema.nodeFromJSON(doc)
    parsed.check()
    if (parsed.type === layerPromptSchema.topNodeType) return parsed
  } catch (error) {
    // Invalid stored documents must not be interpreted as an empty user input.
    void error
  }
}

function isValidLayerRegion(node: ProseMirrorNode) {
  return node.type === layerPromptSchema.nodes.layerRegion && typeof node.attrs.id === 'string' && node.attrs.id.length > 0 && isLayerRegionRect(node.attrs.rect)
}

function isRegionParagraph(paragraph: ProseMirrorNode) {
  // 正文空段和含无效选区的旧段都可编辑，便于用户删除无效选区。
  let onlyRegions = paragraph.childCount > 0
  paragraph.forEach((node) => {
    onlyRegions = onlyRegions && isValidLayerRegion(node)
  })
  return onlyRegions
}

/**
 * 将新选区记录追加到文档尾部。编号沿用稳定 ID 的首次出现顺序，正文和光标原位保留。
 * 已有旧引用可以出现在正文中。结尾只登记一次新 ID，前置标签由视图派生。
 */
export function appendLayerPromptRegion(state: EditorState, id: string, rect: LayerRegionRect): Transaction {
  const region = layerPromptSchema.nodes.layerRegion.create({ id, rect })
  const last = state.doc.lastChild!
  return isRegionParagraph(last)
    ? state.tr.insert(state.doc.content.size - 1, region)
    : state.tr.insert(state.doc.content.size, layerPromptSchema.nodes.paragraph.create(null, region))
}

/** 删除相同 ID 的所有引用，同时回收因此变空的隐藏选区段。首段用于承载标签和正文，始终保留。 */
export function removeLayerPromptRegion(state: EditorState, id: string): Transaction {
  const ranges: { from: number; to: number }[] = []
  state.doc.forEach((paragraph, from) => {
    const positions: number[] = []
    paragraph.forEach((node, offset) => {
      if (node.type === layerPromptSchema.nodes.layerRegion && node.attrs.id === id) positions.push(from + offset + 1)
    })
    if (from > 0 && positions.length && positions.length === paragraph.childCount) {
      ranges.push({ from, to: from + paragraph.nodeSize })
    } else {
      positions.forEach(position => ranges.push({ from: position, to: position + 1 }))
    }
  })
  return ranges.reverse().reduce((transaction, { from, to }) => transaction.delete(from, to), state.tr)
}

/**
 * 从 v1 文档派生前置标签、可见的旧句内引用和隐藏段落。
 * 这些显示结果只供编辑器装饰使用，保存和任务序列化继续读取原始文档。
 */
export function getLayerPromptPresentation(doc: ProseMirrorNode) {
  const regions = getLayerRegions(doc.toJSON())
  const ordinals = new Map(regions.map((region, index) => [region.id, index + 1]))
  const references: { position: number; text: string | undefined }[] = []
  const hiddenParagraphs: { from: number; to: number }[] = []
  let hasBodyText = false
  doc.forEach((paragraph, from) => {
    const regionParagraph = isRegionParagraph(paragraph)
    if (regionParagraph && from > 0) hiddenParagraphs.push({ from, to: from + paragraph.nodeSize })
    let lastBodyTextOffset = -1
    let lastBodyText = ''
    paragraph.forEach((node, offset) => {
      const text = node.text?.trim()
      if (text) {
        lastBodyTextOffset = offset
        lastBodyText = text
      }
    })
    const endsSentence = /[。！？.!?…][”’」』）)]*$/.test(lastBodyText)
    paragraph.forEach((node, offset) => {
      if (node.type === layerPromptSchema.nodes.layerRegion) {
        const position = from + offset + 1
        if (!isValidLayerRegion(node)) {
          references.push({ position, text: '无效选区' })
          return
        }
        // 旧文档把完成句子后的裸标签也保存在正文段落中，只隐藏它的旧显示位置。
        const grouped = regionParagraph || !hasBodyText || (offset > lastBodyTextOffset && endsSentence)
        const ordinal = ordinals.get(node.attrs.id)
        references.push({ position, text: grouped ? undefined : `选区 ${ordinal}` })
      } else if (node.text?.trim()) {
        hasBodyText = true
      }
    })
  })
  return { regions, references, hiddenParagraphs }
}

/** 校验正文事务保留有效选区节点的顺序、几何和旧引用次数。无效的旧节点可在正文中删除。 */
function preservesLayerPromptRegions(before: ProseMirrorNode, after: ProseMirrorNode) {
  const original: ProseMirrorNode[] = []
  before.descendants((node) => {
    if (isValidLayerRegion(node)) original.push(node)
  })
  let matches = true
  let index = 0
  after.descendants((node) => {
    if (isValidLayerRegion(node)) {
      if (!original[index]?.eq(node)) matches = false
      index++
    }
    return matches
  })
  return matches && index === original.length
}

/**
 * 在全文替换或跨标签剪切的同一事务内保留选区及顺序。
 * @returns 修复后是否保留了有效选区及旧引用。无法保留时，调用方应放弃该正文事务。
 */
export function restoreLayerPromptRegions(transaction: Transaction, before: ProseMirrorNode): boolean {
  if (preservesLayerPromptRegions(before, transaction.doc)) return true
  const missing: { node: ProseMirrorNode; position: number }[] = []
  before.descendants((node, position) => {
    if (!isValidLayerRegion(node)) return
    const mapped = transaction.mapping.mapResult(position, 1)
    const current = transaction.doc.nodeAt(mapped.pos)
    if (!mapped.deleted && current?.eq(node)) return
    const target = transaction.doc.resolve(transaction.mapping.map(position, -1))
    // 先在同一份事务结果上定位全部原子，再逆序恢复，避免同位置的引用被逆转。
    missing.push({ node, position: target.parent.inlineContent ? target.pos : Selection.near(target).head })
  })
  missing.reverse().forEach(({ node, position }) => transaction.insert(position, node))
  return preservesLayerPromptRegions(before, transaction.doc)
}

/** 按段落、标签和文字更新，保留未改变内容的映射，不把整段文字包进无关替换。 */
export function createLayerPromptSyncTransaction(state: EditorState, next: ProseMirrorNode) {
  const tr = state.tr
  const appendedAt = new Set<number>()
  const sync = (before: ProseMirrorNode, after: ProseMirrorNode, position: number) => {
    if (before.eq(after)) return
    if (before.isText && after.isText && before.sameMarkup(after)) {
      const oldText = before.text!
      const newText = after.text!
      const preserved = newText.indexOf(oldText)
      if (preserved >= 0) {
        // 前后同时追加时保留中间原文，确保其中的本地编辑仍能真正撤销。
        if (preserved + oldText.length < newText.length) {
          appendedAt.add(position + oldText.length)
          tr.insertText(newText.slice(preserved + oldText.length), position + oldText.length)
        }
        if (preserved) tr.insertText(newText.slice(0, preserved), position)
      } else {
        let start = 0
        let endA = oldText.length
        let endB = newText.length
        while (start < endA && start < endB && oldText[start] === newText[start]) start++
        while (endA > start && endB > start && oldText[endA - 1] === newText[endB - 1]) {
          endA--
          endB--
        }
        tr.insertText(newText.slice(start, endB), position + start, position + endA)
      }
      return
    }
    if (!before.isLeaf && before.sameMarkup(after)) {
      const contentStart = position + (before.type === layerPromptSchema.topNodeType ? 0 : 1)
      if (before.childCount === after.childCount) {
        let end = before.content.size
        for (let i = before.childCount - 1; i >= 0; i--) {
          const child = before.child(i)
          end -= child.nodeSize
          sync(child, after.child(i), contentStart + end)
        }
      } else {
        const start = before.content.findDiffStart(after.content)!
        const end = before.content.findDiffEnd(after.content)!
        const overlap = Math.max(0, start - Math.min(end.a, end.b))
        tr.replace(contentStart + start, contentStart + end.a + overlap, after.slice(start, end.b + overlap))
      }
    } else if (before.isLeaf && !before.isText && before.type === after.type) {
      tr.setNodeMarkup(position, undefined, after.attrs, after.marks)
    } else {
      tr.replaceWith(position, position + before.nodeSize, after)
    }
  }
  sync(state.doc, next, 0)
  if (state.selection instanceof TextSelection && appendedAt.size) {
    const map = (position: number) => tr.doc.resolve(tr.mapping.map(position, appendedAt.has(position) ? -1 : 1))
    tr.setSelection(TextSelection.between(map(state.selection.anchor), map(state.selection.head)))
  }
  return closeHistory(tr).setMeta('addToHistory', false)
}
