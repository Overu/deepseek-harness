import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { baseKeymap } from 'prosemirror-commands'
import { closeHistory, history, isHistoryTransaction, redo, undo } from 'prosemirror-history'
import { keymap } from 'prosemirror-keymap'
import { Fragment, Slice, type Node as ProseMirrorNode } from 'prosemirror-model'
import { EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state'
import { Decoration, DecorationSet, type DirectEditorProps, type EditorView } from 'prosemirror-view'
import { v4 as uuidv4 } from 'uuid'
import { usePreventWheelZoom } from '@/hooks/usePreventWheelZoom'
import { mountPromptEditorView } from './mountPromptEditorView'
import { createPromptPlaceholderPlugin } from './promptPlaceholder'
import LayerRegionHoverPreview, { type LayerRegionHoverTarget } from './LayerRegionHoverPreview'
import {
  appendLayerPromptRegion,
  createLayerPromptSyncTransaction,
  getLayerPromptPresentation,
  layerPromptSchema as schema,
  parseLayerPromptDoc,
  removeLayerPromptRegion,
  restoreLayerPromptRegions,
} from './layerPromptDocument'
import { getLayerRegionCropStyle, getLayerRegionPreviewLayout } from './layerRegionHoverGeometry'
import {
  createLayerPromptDoc,
  getLayerRegions,
  isLayerRegionRect,
  MAX_LAYER_REGIONS,
  type ImageLayeringSource,
  type LayerPromptDoc,
  type LayerRegion,
  type LayerRegionRect,
} from './imageLayoutParams'

const LAYER_PROMPT_PLACEHOLDER = '描述或框选希望拆分的图层,留空则自动识别并拆分。例如:把画面拆成背景、主体、文字三层。'
const LAYER_PROMPT_BODY_START = 1
const LAYER_REGION_EDIT = 'layerPromptRegionEdit'
const layerPromptPlaceholder = createPromptPlaceholderPlugin(() => LAYER_PROMPT_PLACEHOLDER)

export interface LayerPromptEditorHandle {
  /**
   * 读取运行和保存所需的最新提示词快照。
   * @returns 编辑器当前的结构化文档。视图未就绪时返回传入的文档。
   */
  getDoc: () => LayerPromptDoc
  /**
   * 读取来源切换交接快照，等待已观察到的组合结束提交，不要求向旧输入保存器发布。
   * @param signal 入图准备的作用域。传入时可等待当前中文组合完成，后续输入切换时取消等候。
   * @returns 已稳定的文档及其最后发布基线；尚无结构化保存时基线为 null。
   * 未要求等待且组合未结束，或编辑器失效时返回 undefined。
   */
  readSettledDoc?: (signal?: AbortSignal) => Promise<{ doc: LayerPromptDoc; baseDoc: LayerPromptDoc | null } | undefined>
  /** 保存或运行前等待组合结束后的 DOM 提交；组合尚未完成、不可写或实例失效时返回 false。 */
  flush: () => Promise<boolean>
  /** 包括尚未发布的组合输入，供分层私有退出保存登记核对。 */
  hasPendingChanges: () => boolean
  /**
   * 按绘制顺序登记新选区。新标签紧跟已有标签并始终排在用户正文前，不使用正文光标作为插入点。
   * 先画四框再写正文时，第五枚标签仍位于第四枚标签与正文之间。
   * @param rect 相对于实际输入图的归一化矩形。
   * @returns 已插入的选区 ID，供框选面板激活。编辑器不可写、坐标无效或达到上限时返回 undefined。
   */
  addRegion: (rect: LayerRegionRect) => string | undefined
  /**
   * 在一次可撤销的事务中更新同一选区的全部提示词引用。
   * @param id 要更新的选区 ID。
   * @param rect 移动或缩放确认后的归一化矩形。
   * @returns 无返回值。编辑器不可写、坐标无效或 ID 未命中时不发布修改。
   */
  updateRegion: (id: string, rect: LayerRegionRect) => void
  /**
   * 在一次可撤销的事务中删除同一选区的全部提示词引用。
   * @param id 要删除的选区 ID，可同时命中多处引用。
   * @returns 无返回值。编辑器不可写或 ID 未命中时不发布修改。
   */
  removeRegion: (id: string) => void
}

interface LayerPromptEditorProps {
  doc: LayerPromptDoc
  sourceImage: string
  sourceDimensions?: Pick<ImageLayeringSource, 'width' | 'height'>
  previewEnabled: boolean
  disabled: boolean
  activeRegionId?: string | null
  onActiveRegionChange?: (id: string | null) => void
  docIsLocal?: boolean
  hasStoredPrompt?: boolean
  onSyncError?: (message?: string) => void
  onPendingChange?: (pending: boolean) => void
  onDocChange: (doc: LayerPromptDoc, baseDoc?: LayerPromptDoc | null) => boolean | void
}

function normalizePastedContent(fragment: Fragment, ordinals: Map<string, number>): Fragment {
  const nodes: ProseMirrorNode[] = []
  fragment.forEach((node) => {
    if (node.type === schema.nodes.layerRegion) {
      const ordinal = ordinals.get(node.attrs.id)
      nodes.push(schema.text(ordinal ? `选区 ${ordinal}` : '选区'))
    } else {
      nodes.push(node.isLeaf ? node : node.copy(normalizePastedContent(node.content, ordinals)))
    }
  })
  return Fragment.fromArray(nodes)
}

function syncActiveRegionToken(chip: HTMLElement, id: string | null | undefined) {
  const active = String(chip.dataset.layerRegionToken === id)
  chip.dataset.active = active
  chip.setAttribute('aria-pressed', active)
}

/** 正文选择不跨到开头或末尾的隐藏选区，保留第一段作为可编辑位置。 */
function getBodyRange(doc: ProseMirrorNode) {
  const { references, hiddenParagraphs } = getLayerPromptPresentation(doc)
  const hiddenAtoms = new Set(references.filter(reference => !reference.text).map(reference => reference.position))
  let from = 1
  while (hiddenAtoms.has(from)) from += 1
  let end = doc.content.size
  for (const paragraph of hiddenParagraphs.slice().reverse()) {
    if (paragraph.to !== end) break
    end = paragraph.from
  }
  let to = end - 1
  while (hiddenAtoms.has(to - 1)) to -= 1
  return { from, to: Math.max(from, to) }
}

const LayerPromptEditor = forwardRef<LayerPromptEditorHandle, LayerPromptEditorProps>(function LayerPromptEditor(props, ref) {
  const containerRef = useRef<HTMLDivElement>(null)
  usePreventWheelZoom(containerRef)
  const viewRef = useRef<EditorView | null>(null)
  const composingRef = useRef(false)
  const publishedDocRef = useRef<ProseMirrorNode | null>(null)
  const flushRef = useRef<() => Promise<boolean>>(async () => false)
  const readSettledRef = useRef<NonNullable<LayerPromptEditorHandle['readSettledDoc']>>(async () => undefined)
  const pendingRef = useRef<() => boolean>(() => false)
  const syncRef = useRef(() => {})
  const updateThumbnails = useRef(new Map<Node, (source: string) => void>())
  const propsRef = useRef(props)
  propsRef.current = props
  const [hoverPreview, setHoverPreview] = useState<LayerRegionHoverTarget | null>(null)
  const closePreview = useCallback((anchor?: HTMLElement) => {
    // 坐标或编号变化会重建标签，旧 DOM 的离开事件只关闭它自己的浮层。
    setHoverPreview(current => (!anchor || current?.anchor === anchor ? null : current))
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      getDoc: () => viewRef.current?.state.doc.toJSON() ?? propsRef.current.doc,
      readSettledDoc: signal => readSettledRef.current(signal),
      flush: () => flushRef.current(),
      hasPendingChanges: () => pendingRef.current(),
      addRegion(rect) {
        const view = viewRef.current
        if (!view || propsRef.current.disabled || composingRef.current || view.composing || !isLayerRegionRect(rect)) return
        if (getLayerRegions(view.state.doc.toJSON()).length >= MAX_LAYER_REGIONS) return
        const id = uuidv4()
        view.dispatch(closeHistory(appendLayerPromptRegion(view.state, id, rect).setMeta(LAYER_REGION_EDIT, true)))
        return id
      },
      updateRegion(id, rect) {
        const view = viewRef.current
        if (!view || propsRef.current.disabled || composingRef.current || view.composing || !isLayerRegionRect(rect)) return
        const transaction = view.state.tr
        view.state.doc.descendants((node, position) => {
          if (node.type === schema.nodes.layerRegion && node.attrs.id === id) {
            transaction.setNodeMarkup(position, undefined, { id, rect })
          }
        })
        if (transaction.docChanged) view.dispatch(closeHistory(transaction.setMeta(LAYER_REGION_EDIT, true)))
      },
      removeRegion(id) {
        const view = viewRef.current
        if (!view || propsRef.current.disabled || composingRef.current || view.composing) return
        const transaction = removeLayerPromptRegion(view.state, id)
        if (transaction.docChanged) view.dispatch(closeHistory(transaction.setMeta(LAYER_REGION_EDIT, true)))
      },
    }),
    [],
  )

  useEffect(() => {
    if (!containerRef.current) return
    // 旧节点可能没有有效文档，仅初始化保留空白兼容。
    const initial = parseLayerPromptDoc(propsRef.current.doc) ?? schema.nodeFromJSON(createLayerPromptDoc())
    publishedDocRef.current = initial
    let compositionTimer: ReturnType<typeof setTimeout> | undefined
    let settled = Promise.resolve()
    let resolveSettled: (() => void) | undefined
    let baseDoc = propsRef.current.doc
    let hasStoredPrompt = propsRef.current.hasStoredPrompt ?? true
    let handledInput = propsRef.current.doc
    let invalidInput = false
    let destroyed = false
    let finishCompositionHandoff: (() => void) | undefined
    const finishCompositionWait = () => {
      clearTimeout(compositionTimer)
      compositionTimer = undefined
      resolveSettled?.()
      resolveSettled = undefined
    }
    const reportPending = () => propsRef.current.onPendingChange?.(pendingRef.current())
    /**
     * 将已提交的编辑器事务交给节点保存，等待输入法组合结束并跳过重复文档。
     * @returns 文档是否已交接；组合未结束、当前不可写或父级拒绝时保留未发布状态。
     */
    const publish = () => {
      const view = viewRef.current
      if (!view || destroyed || view.composing || composingRef.current) return false
      if (publishedDocRef.current?.eq(view.state.doc)) return true
      if (propsRef.current.disabled || invalidInput) return false
      const doc = view.state.doc
      const input = propsRef.current.doc
      if (propsRef.current.onDocChange(doc.toJSON(), hasStoredPrompt ? baseDoc : null) === false) return false
      publishedDocRef.current = doc
      baseDoc = doc.toJSON()
      hasStoredPrompt = true
      handledInput = input
      return true
    }
    const syncIncoming = () => {
      const input = propsRef.current.doc
      if (destroyed) return
      if (input === handledInput) {
        if (publishedDocRef.current?.eq(view.state.doc)) hasStoredPrompt = propsRef.current.hasStoredPrompt ?? true
        return
      }
      const next = parseLayerPromptDoc(input)
      if (!next) {
        closePreview()
        handledInput = input
        invalidInput = true
        propsRef.current.onSyncError?.('图像分层提示词数据无效，已保留当前编辑内容，请核对后重试')
        return
      }
      if (invalidInput) propsRef.current.onSyncError?.()
      invalidInput = false
      if (next.eq(view.state.doc) && publishedDocRef.current?.eq(next)) {
        baseDoc = input
        hasStoredPrompt = propsRef.current.hasStoredPrompt ?? true
      }
      if (next.eq(view.state.doc) || propsRef.current.docIsLocal || publishedDocRef.current?.eq(next)) {
        handledInput = input
        return
      }
      if (view.composing || composingRef.current || compositionTimer || !publishedDocRef.current?.eq(view.state.doc)) return
      const tr = createLayerPromptSyncTransaction(view.state, next)
      if (!tr.doc.eq(next)) return
      closePreview()
      view.updateState(view.state.apply(tr))
      publishedDocRef.current = next
      baseDoc = input
      hasStoredPrompt = propsRef.current.hasStoredPrompt ?? true
      handledInput = input
    }
    const renderChip = (owner: Document, region: LayerRegion, ordinal: number) => {
      const chip = owner.createElement('span')
      // 沿用媒体引用标签的胶囊尺寸，图上激活仍使用原选区 ID。
      chip.className =
        'mx-1 inline-flex h-6 cursor-pointer select-none items-center gap-1 whitespace-nowrap rounded-full bg-fill px-2 align-middle text-sm text-foreground transition-colors hover:bg-divider focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-outline-focus dark:focus-visible:ring-ring'
      chip.contentEditable = 'false'
      chip.tabIndex = 0
      chip.dataset.layerRegionToken = region.id
      chip.setAttribute('role', 'button')
      const name = `选区 ${ordinal}`
      chip.setAttribute('aria-label', `在图中选中${name}`)
      syncActiveRegionToken(chip, propsRef.current.activeRegionId)

      const thumbnail = owner.createElement('span')
      // 头像沿用圆形视口，内部仍按选框坐标裁切原图。
      thumbnail.className = 'pointer-events-none relative block h-4 w-4 shrink-0 overflow-hidden rounded-full'
      const image = owner.createElement('img')
      image.alt = ''
      image.draggable = false
      image.className = 'absolute max-w-none'
      Object.assign(image.style, getLayerRegionCropStyle(region.rect))
      thumbnail.appendChild(image)
      chip.append(thumbnail, owner.createTextNode(name))

      const updateThumbnail = (source: string) => {
        thumbnail.hidden = !source
        if (!source) image.removeAttribute('src')
        else if (image.getAttribute('src') !== source) image.src = source
      }
      updateThumbnail(propsRef.current.sourceImage)
      updateThumbnails.current.set(chip, updateThumbnail)

      chip.onpointerenter = (event) => {
        const { previewEnabled, sourceImage, sourceDimensions } = propsRef.current
        if (event.pointerType === 'touch' || !previewEnabled || !sourceImage || invalidInput) return
        // 仅以同地址且已加载的缩略图作为自然尺寸的后备来源。
        const loaded = image.complete && image.getAttribute('src') === sourceImage && image.currentSrc === image.src
        const dimensions = sourceDimensions ?? (loaded ? { width: image.naturalWidth, height: image.naturalHeight } : null)
        const layout = dimensions && getLayerRegionPreviewLayout(chip, region.rect, dimensions)
        if (layout) setHoverPreview({ anchor: chip, name, rect: region.rect, sourceImage, layout })
      }
      chip.onpointerleave = chip.onpointercancel = () => closePreview(chip)
      const activate = () => propsRef.current.onActiveRegionChange?.(region.id)
      chip.onmousedown = event => event.preventDefault()
      chip.onclick = activate
      chip.onkeydown = (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.stopPropagation()
        activate()
      }
      return chip
    }

    const decorate = (doc: ProseMirrorNode) => {
      const { regions, references, hiddenParagraphs } = getLayerPromptPresentation(doc)
      // 标签都锚定在首段起点，负 side 按文档序排在正文前。几何或编号变化时重建对应标签。
      const decorations = regions.map((region, index) =>
        Decoration.widget(LAYER_PROMPT_BODY_START, view => renderChip(view.dom.ownerDocument, region, index + 1), {
          side: index - regions.length - 1,
          key: JSON.stringify([region, index]),
          ignoreSelection: true,
          stopEvent: () => true,
          destroy(chip) {
            updateThumbnails.current.delete(chip)
            if (!destroyed) closePreview(chip as HTMLElement)
          },
        }),
      )
      for (const { from, to } of hiddenParagraphs) decorations.push(Decoration.node(from, to, { hidden: '' }))
      for (const { position, text } of references)
        decorations.push(Decoration.node(position, position + 1, {}, { layerReference: true, text }))
      // 空正文时给原生光标保留 1px 行内空间。仅当标签占满一行时，光标才随占位移到下一行行首。
      // 灰字用伪元素独立排版，换行时不参与可编辑文本的选区定位。
      if (regions.length && !doc.textContent.replace(/[\s\u200b]/g, '')) {
        decorations.push(
          Decoration.widget(
            LAYER_PROMPT_BODY_START,
            (view) => {
              const hint = view.dom.ownerDocument.createElement('span')
              hint.dataset.promptPlaceholder = LAYER_PROMPT_PLACEHOLDER
              hint.className =
                "pointer-events-none text-sm text-muted-foreground opacity-45 before:inline-block before:h-[1em] before:w-px before:content-[''] after:select-none after:content-[attr(data-prompt-placeholder)]"
              return hint
            },
            { key: 'layer-prompt-placeholder', side: 1 },
          ),
        )
      }
      return DecorationSet.create(doc, decorations)
    }
    const presentation = new Plugin<DecorationSet>({
      state: {
        init: (_, state) => decorate(state.doc),
        apply: (transaction, previous) => (transaction.docChanged ? decorate(transaction.doc) : previous),
      },
      props: {
        decorations(state) {
          return this.getState(state)
        },
      },
    })
    const viewProps: DirectEditorProps = {
      state: EditorState.create({
        doc: initial,
        selection: TextSelection.create(initial, getBodyRange(initial).from),
        plugins: [history(), keymap({ 'Mod-z': undo, 'Mod-y': redo, 'Mod-Shift-z': redo }), keymap(baseKeymap), presentation, layerPromptPlaceholder],
      }),
      editable: () => !propsRef.current.disabled,
      attributes: () => ({
        'aria-label': '分层要求',
        'aria-multiline': 'true',
        'aria-readonly': String(propsRef.current.disabled),
        role: 'textbox',
        class: 'min-h-[100px] w-full whitespace-pre-wrap break-words py-2 text-foreground outline-none',
      }),
      dispatchTransaction(transaction: Transaction) {
        // 范围替换和剪切只编辑文字。显式图面事务和历史回放仍可修改选区。
        if (
          transaction.docChanged &&
            !transaction.getMeta(LAYER_REGION_EDIT) &&
            !isHistoryTransaction(transaction) &&
            !restoreLayerPromptRegions(transaction, view.state.doc)
        ) {
          view.updateState(view.state)
          return
        }
        view.updateState(view.state.apply(transaction))
        if (transaction.docChanged) {
          closePreview()
          publish()
        }
        reportPending()
      },
      clipboardTextSerializer: (slice, editorView) => {
        const doc = editorView.state.doc
        // 隐藏的登记节点只保存选区，复制正文时只输出可见的旧句内引用。
        const visibleReferences = new Map(
          getLayerPromptPresentation(doc).references.map(({ position, text }) => [doc.nodeAt(position), text]),
        )
        return slice.content.textBetween(0, slice.content.size, '\n', node => visibleReferences.get(node) ?? '')
      },
      clipboardTextParser: text => Slice.maxOpen(schema.nodeFromJSON(createLayerPromptDoc(text.replace(/\r\n?/g, '\n'))).content),
      transformPasted(slice, editorView) {
        // 粘贴的编号作为普通文字，避免把旧 ID 提前到文档首处并改变框号。
        const ordinals = new Map(getLayerRegions(editorView.state.doc.toJSON()).map(({ id }, index) => [id, index + 1]))
        return new Slice(normalizePastedContent(slice.content, ordinals), slice.openStart, slice.openEnd)
      },
      handleKeyDown(editorView, event) {
        const { selection } = editorView.state
        // 空正文的插入点已在标签后，裸 End 不应让 Chromium 按灰字末尾移动原生光标。
        if (
          event.key === 'End' &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.isComposing &&
          !editorView.composing &&
          !composingRef.current &&
          editorView.editable &&
          selection.empty &&
          selection.from === LAYER_PROMPT_BODY_START &&
          !selection.$from.parent.textContent &&
          editorView.dom.querySelector('[data-prompt-placeholder]')
        ) {
          return true
        }
        if (event.key.toLowerCase() !== 'a' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.isComposing) return false
        const { doc, tr } = editorView.state
        const { from, to } = getBodyRange(doc)
        editorView.dispatch(tr.setSelection(TextSelection.create(doc, from, to)))
        return true
      },
      handleDOMEvents: {
        keydown: (_view, event) => {
          event.stopPropagation()
          return false
        },
        paste: (_view, event) => {
          event.stopPropagation()
          return false
        },
        drop: (_view, event) => {
          event.stopPropagation()
          return false
        },
        compositionstart: () => {
          finishCompositionWait()
          composingRef.current = true
          reportPending()
          return false
        },
        compositionend: () => {
          composingRef.current = false
          finishCompositionWait()
          settled = new Promise(resolve => (resolveSettled = resolve))
          compositionTimer = setTimeout(() => {
            compositionTimer = undefined
            if (view.composing && !composingRef.current) {
              // 组合期间切为只读时，库会跳过内置 compositionend。用公开状态事务结束残留组合，并恢复选区；不放开编辑或改动文档、历史。
              const { selection, storedMarks } = view.state
              view.updateState(
                view.state.apply(view.state.tr.setSelection(TextSelection.between(selection.$head, selection.$head)).setStoredMarks([]).setMeta('addToHistory', false)),
              )
              view.updateState(view.state.apply(view.state.tr.setSelection(selection).setStoredMarks(storedMarks).setMeta('addToHistory', false)))
            }
            syncIncoming()
            publish()
            finishCompositionWait()
            reportPending()
          }, 25)
          return false
        },
        blur: () => {
          publish()
          reportPending()
          return false
        },
      },
      nodeViews: {
        layerRegion(_node, editorView, _getPosition, decorations) {
          const dom = editorView.dom.ownerDocument.createElement('span')
          dom.contentEditable = 'false'
          const update = (node: ProseMirrorNode, ranges: readonly Decoration[]) => {
            if (node.type !== schema.nodes.layerRegion) return false
            const text = ranges.find(range => range.spec.layerReference)?.spec.text as string | undefined
            dom.textContent = text ?? ''
            dom.hidden = !text
            return true
          }
          update(_node, decorations)
          return { dom, update }
        },
      },
    }
    const { view, dispose } = mountPromptEditorView(containerRef.current, viewProps, viewRef)
    syncRef.current = syncIncoming
    pendingRef.current = () =>
      !destroyed &&
        Boolean(
          view.composing || composingRef.current || compositionTimer || !publishedDocRef.current?.eq(view.state.doc),
        )
    readSettledRef.current = async (signal) => {
      if (composingRef.current && signal && !signal.aborted) {
        // 只等本编辑器结束当前输入法组合；入图再次变化时移除监听，旧稿不会交给新的准备操作。
        await new Promise<void>((resolve) => {
          const finish = () => {
            view.dom.removeEventListener('compositionend', finish)
            signal.removeEventListener('abort', finish)
            if (finishCompositionHandoff === finish) finishCompositionHandoff = undefined
            resolve()
          }
          finishCompositionHandoff = finish
          view.dom.addEventListener('compositionend', finish, { once: true })
          signal.addEventListener('abort', finish, { once: true })
        })
      }
      if (signal?.aborted || composingRef.current) return
      while (compositionTimer) {
        await settled
        if (destroyed || view.composing || composingRef.current) return
      }
      if (signal?.aborted || destroyed || viewRef.current !== view || view.composing) return
      return { doc: view.state.doc.toJSON(), baseDoc: hasStoredPrompt ? baseDoc : null }
    }
    flushRef.current = async () => {
      if (composingRef.current) return false
      while (compositionTimer) {
        await settled
        if (destroyed || view.composing || composingRef.current) return false
      }
      if (destroyed || viewRef.current !== view || view.composing) return false
      syncIncoming()
      const published = !invalidInput && publish()
      reportPending()
      return published
    }
    reportPending()

    return () => {
      // 先中止旧输入交接。销毁视图时 widget 的清理回调会同步执行。
      destroyed = true
      finishCompositionHandoff?.()
      finishCompositionWait()
      flushRef.current = async () => false
      readSettledRef.current = async () => undefined
      pendingRef.current = () => false
      syncRef.current = () => {}
      if (viewRef.current === view) viewRef.current = null
      composingRef.current = false
      dispose()
    }
  }, [closePreview])

  useEffect(() => {
    syncRef.current()
  }, [props.doc, props.docIsLocal, props.hasStoredPrompt])

  useEffect(() => {
    viewRef.current?.setProps({ editable: () => !props.disabled })
    if (!props.disabled) void flushRef.current()
  }, [props.disabled])

  useEffect(() => {
    closePreview()
    updateThumbnails.current.forEach(update => update(props.sourceImage))
  }, [closePreview, props.sourceImage])

  useEffect(() => {
    if (!props.previewEnabled) closePreview()
  }, [closePreview, props.previewEnabled])

  useEffect(() => {
    containerRef.current?.querySelectorAll<HTMLElement>('[data-layer-region-token]').forEach((chip) => {
      syncActiveRegionToken(chip, props.activeRegionId)
    })
  }, [props.activeRegionId])

  return (
    <>
      <div
        ref={containerRef}
        onPointerDown={event => event.stopPropagation()}
        onPointerLeave={() => closePreview()}
        className='nodrag nopan nowheel mb-2 max-h-[300px] min-w-0 select-text overflow-y-auto bg-transparent text-base [contain:inline-size] md:text-sm [&::-webkit-scrollbar]:hidden [&_p]:m-0 [&_[data-placeholder]]:relative [&_[data-placeholder]]:before:pointer-events-none [&_[data-placeholder]]:before:absolute [&_[data-placeholder]]:before:text-muted-foreground [&_[data-placeholder]]:before:content-[attr(data-placeholder)]'
      />
      {hoverPreview && props.previewEnabled && hoverPreview.sourceImage === props.sourceImage &&
        <LayerRegionHoverPreview target={hoverPreview} onClose={closePreview} />}
    </>
  )
})

export default LayerPromptEditor
