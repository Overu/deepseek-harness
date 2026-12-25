import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent, type ReactNode } from 'react'
import type { Editor } from '@tiptap/react'
import { NodeToolbar, Position } from '@xyflow/react'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { CollaborationView } from '../../../../../../src/collaboration/view'
import { collaborationMessage } from '../../../../../../src/collaboration/error-message'
import { getCanvasViewBinding } from '../../../../../../src/canvas-service-binding'
import { DOCUMENT_UPLOAD_POLICY, parseCanvasDocument } from '../../../../../../src/collaboration/documentImport'
import type { NodeEdit } from '../../../../../../src/collaboration/view'
import RichTextEditor, { type TextEditorPosition } from '../../components/richText/RichTextEditor'
import { UploadChoices } from '../../components/nodeControl/UploadChoices'
import TextNodeToolbar from './TextNodeToolbar'
import styles from './index.module.less'
import { nativeTextCopy as copy } from './nativeTextCopy'

/** Edit through the resident collaboration service without projecting a draft into the confirmed graph. */
export function NativeTextBody({ id, value, title, collaboration, operations, toolbarVisible, editProtected, onBusyChange }: {
  id: string
  value: string
  title: string
  collaboration: CollaborationView
  operations?: ReactNode
  toolbarVisible?: boolean
  editProtected?: boolean
  onBusyChange?: (busy: boolean) => void
}) {
  const state = useSyncExternalStore(collaboration.subscribe, collaboration.getState, collaboration.getState)
  const active = !editProtected && state.selectedId === id && state.locked && state.canDraft
  const content = state.selectedId === id ? state.draft ?? value : value
  const [editing, setEditing] = useState(false)
  const [modal, setModal] = useState(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [modalEditor, setModalEditor] = useState<Editor | null>(null)
  const positionRef = useRef<TextEditorPosition | null>(null)
  const savedPosition = useRef<{ value: string; position: TextEditorPosition } | null>(null)
  const contentRef = useRef(content)
  contentRef.current = content
  const hadLock = useRef(false)
  const documentInput = useRef<HTMLInputElement>(null)
  const documentEdit = useRef<{ edit: NodeEdit; actor: string; canvasId: string } | undefined>(undefined)
  const documentAbort = useRef<AbortController | undefined>(undefined)
  const [documentBusy, setDocumentBusy] = useState(false)

  useEffect(() => () => documentAbort.current?.abort(), [])

  useEffect(() => {
    if (hadLock.current && !active) {
      setEditing(false)
      setModal(false)
    }
    hadLock.current = active
  }, [active])

  const update = useCallback((next: string) => {
    try {
      collaboration.change(id, next)
      contentRef.current = next
    } catch (error) {
      toast.error(collaborationMessage(error))
    }
  }, [collaboration, id])

  const copyContent = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(content)
      toast.success(copy.copied)
    } catch {
      toast.error(copy.copyFailed)
    }
  }, [content])

  const closeModal = useCallback(() => {
    if (positionRef.current) savedPosition.current = { value: contentRef.current, position: positionRef.current }
    setModal(false)
  }, [])
  const openModal = useCallback(() => {
    positionRef.current = null
    setEditing(false)
    setModal(true)
  }, [])
  const openDocument = () => {
    const current = collaboration.getState()
    const binding = getCanvasViewBinding()
    if (!active || content || documentBusy || current.hasDraft || !collaboration.graph || binding?.collaboration !== collaboration) return
    try {
      const edit = collaboration.graph.edit(id)
      edit.recordActivity()
      documentEdit.current = { edit, actor: current.actorUserId, canvasId: binding.canvasId }
      documentInput.current?.click()
    } catch (error) { toast.error(collaborationMessage(error)) }
  }
  const importDocument = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    const captured = documentEdit.current
    documentEdit.current = undefined
    if (!file || !captured || documentAbort.current) return
    const controller = new AbortController()
    documentAbort.current = controller
    setDocumentBusy(true)
    onBusyChange?.(true)
    const current = () => {
      const binding = getCanvasViewBinding()
      const next = collaboration.getState()
      return !controller.signal.aborted && binding?.collaboration === collaboration && binding.canvasId === captured.canvasId &&
        next.actorUserId === captured.actor &&
        next.selectedId === id &&
        next.locked &&
        next.canDraft &&
        !next.hasDraft &&
        captured.edit.isCurrent()
    }
    try {
      const text = await parseCanvasDocument(file, captured.canvasId, captured.actor, current, controller.signal)
      if (!current()) throw new Error('画布或节点编辑权已变化，请重新选择')
      collaboration.change(id, text)
      await collaboration.save(id, text)
      if (!controller.signal.aborted) toast.success('文档已导入')
    } catch (error) {
      if (!controller.signal.aborted) toast.error(collaborationMessage(error))
    } finally {
      if (documentAbort.current === controller) documentAbort.current = undefined
      if (!controller.signal.aborted) { setDocumentBusy(false); onBusyChange?.(false) }
    }
  }

  return <>
    <div className='relative w-full h-full border border-white/25 rounded-2xl overflow-hidden bg-[#1f1f1f]' data-collaboration-draft>
      {documentBusy ? <div role='status' className='flex h-full items-center justify-center text-foreground'>正在导入文档…</div>
        : content || editing ? <RichTextEditor
          value={content}
          onChange={update}
          onBlur={() => setEditing(false)}
          onEditorReady={setEditor}
          onDoubleClick={() => { if (!editProtected) setEditing(true) }}
          scrollable={state.selectedId === id || editing}
          editable={editing && active && !modal}
          autoFocus={editing && active && !modal}
          className='bg-transparent'
          placeholder={copy.placeholder}
        /> : !editProtected && <div className={styles.bgImage} onDoubleClick={(event) => {
          if (!(event.target instanceof Element && event.target.closest('button'))) setEditing(true)
        }}>
          <input ref={documentInput} type='file' accept={DOCUMENT_UPLOAD_POLICY.allowedExtensions.join(',')} onChange={importDocument} hidden />
          <UploadChoices type='text' selected={state.selectedId === id} documentEntry>
            {({ local, library, localClass, libraryClass }) => <>
              <button type='button' aria-label='本地上传文档' disabled={!active || !collaboration.graph || state.hasDraft} onClick={openDocument}
                className={localClass + ' nodrag nopan disabled:pointer-events-none'}>{local}</button>
              <button type='button' disabled={!active} onClick={() => setEditing(true)}
                className={libraryClass + ' nodrag nopan disabled:pointer-events-none'}>{library}</button>
            </>}
          </UploadChoices>
        </div>}
    </div>
    <NodeToolbar isVisible={toolbarVisible ?? active} position={Position.Top} align='center' offset={36}>
      <div data-native-actions className='flex items-center gap-1'>
        {!editProtected && <TextNodeToolbar editor={editing && active ? editor : null} mode='node' onOpenModal={active && !documentBusy ? openModal : undefined} />}
        {operations}
      </div>
    </NodeToolbar>
    <Dialog open={modal} onOpenChange={(open) => { if (!open) closeModal() }}>
      <DialogContent aria-describedby={undefined} data-collaboration-draft className='flex flex-col h-[min(85dvh,640px)] w-[min(92vw,860px)] max-w-none overflow-hidden rounded-2xl border border-white/10 bg-[#262626] p-0 shadow-2xl [&>button]:hidden' overlayClassName='bg-black/60 backdrop-blur-xs'>
        <DialogHeader className='flex flex-row items-center justify-between border-b border-white/10 px-5 py-3 space-y-0'>
          <DialogTitle className='text-sm sm:text-base font-semibold text-white/90 truncate max-w-[200px]'>{title || copy.title}</DialogTitle>
          <TextNodeToolbar editor={active ? modalEditor : null} mode='modal' onCopyContent={() => void copyContent()} onCloseModal={closeModal} />
        </DialogHeader>
        <div className='flex-1 min-h-0 overflow-y-auto px-4 py-3 bg-[#1e1e1e]' data-collaboration-draft>
          <RichTextEditor value={content} onChange={update} onEditorReady={setModalEditor} editable={active} autoFocus={active} initialPosition={savedPosition.current?.value === content ? savedPosition.current.position : undefined} positionRef={positionRef} className='min-h-full text-base' placeholder={copy.modalPlaceholder} />
        </div>
      </DialogContent>
    </Dialog>
  </>
}
