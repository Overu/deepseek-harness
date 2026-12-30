import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { collaborationMessage } from '../error-message'
import { CollaborationError } from '../protocol'
import { createVideoEditorBridge } from './bridge'
import { createVideoDraft, type VideoDraftEntry } from './draft'
import { videoEditorProjectId } from './identity'
import { canvasEditorCopy as copy } from '../../locales'
import type { VideoEditorBridge, VideoEditorModule, VideoEditorProject, VideoEditorSession } from './session'

interface OpenEditor {
  session: VideoEditorSession
  module: VideoEditorModule
  bridge: VideoEditorBridge
  close(): void
  arm(): void
  retainDraft(): boolean
}
interface Recovery {
  drafts: VideoDraftEntry[]
  open(entry: VideoDraftEntry | undefined, restore: boolean): void
  cancel(): void
}

/** Open the baseline editor only after a node-scoped lease has been acquired. */
export function VideoEditorControl({ trigger, open, load, theme = 'dark', disabled = false }: {
  open(): Promise<VideoEditorSession>
  load(): Promise<VideoEditorModule>
  theme?: 'light' | 'dark'
  trigger?(start: () => void, busy: boolean): React.ReactNode
  disabled?: boolean
}) {
  const [editor, setEditor] = useState<OpenEditor>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lost, setLost] = useState(false)
  const [bootError, setBootError] = useState(false)
  const [saveFailure, setSaveFailure] = useState(false)
  const [recovery, setRecovery] = useState<Recovery>()
  const [exportRecovery, setExportRecovery] = useState<VideoEditorSession['exportRecovery']>()
  const mounted = useRef(true)
  const opening = useRef(false)
  const current = useRef<OpenEditor | undefined>(undefined)
  const pendingClose = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; pendingClose.current?.(); current.current?.close(); current.current = undefined }
  }, [])
  const close = () => {
    current.current?.close()
    current.current = undefined
    setEditor(undefined)
    setLost(false)
    setBootError(false)
    setSaveFailure(false)
  }
  const start = async () => {
    if (opening.current) return
    opening.current = true
    setBusy(true); setError('')
    try {
      const module = await load()
      if (!mounted.current) return
      const session = await open()
      if (!mounted.current) return
      session.assertActive()
      if (session.exportRecovery?.pending) {
        if (mounted.current) setExportRecovery(session.exportRecovery)
        return
      }
      let active = true
      const localProjectId = await videoEditorProjectId(session)
      session.assertActive()
      const drafts = createVideoDraft(session, window.localStorage)
      let cacheUnsafe = false
      let restored: VideoEditorProject | undefined
      const bridge = createVideoEditorBridge(session, () => active, {
        initial: project => restored ?? project,
        localProjectId,
        bootFailure: (failure) => {
          cacheUnsafe = true
          active = false
          if (mounted.current) { setError(collaborationMessage(failure)); setBootError(true) }
        },
        canDiscardLocalProject: () => {
          try { return !cacheUnsafe && !drafts.hasPending() }
          catch { return false }
        },
        saving: (content) => { drafts.write(content); return drafts.generation() },
        failed: (failure) => {
          if (mounted.current) { setError(collaborationMessage(failure)); setSaveFailure(true) }
        },
        saved: (saved, generation) => {
          try { drafts.saved(saved, generation) }
          catch (failure) { if (mounted.current) setError(collaborationMessage(failure)) }
        },
      })
      const project = await bridge.getProject({ canvasId: session.canvasId, nodeId: session.nodeId })
      if (!mounted.current) { active = false; return }
      const candidates = drafts.prepare(project)
      const finish = (candidate: VideoDraftEntry | undefined, restore: boolean) => {
        if (!mounted.current || !active) return
        try {
          session.assertActive()
          if (candidate) {
            drafts.select(candidate)
            if (restore) {
              if (!candidate.matches) throw new Error('云端工程已变化，请先下载草稿并在基线画布核对')
              restored = { canvasId: session.canvasId, nodeId: session.nodeId,
                createdAt: project?.createdAt ?? new Date().toISOString(), updatedAt: project?.updatedAt ?? new Date().toISOString(),
                document: candidate.draft.document, mediaRefs: candidate.draft.mediaRefs }
            } else drafts.discard(candidate)
          }
          const observer = module.observeDraft?.(
            localProjectId,
            [...((restored ?? project)?.mediaRefs ?? []), ...session.initialMedia], (value) => {
              try { drafts.write(value) }
              catch (failure) { cacheUnsafe = true; if (mounted.current) setError(collaborationMessage(failure)) }
            }, (failure) => { cacheUnsafe = true; if (mounted.current) setError(collaborationMessage(failure)) })
          const next: OpenEditor = {
            session, module, bridge,
            arm: () => { observer?.arm(); try { session.recordActivity() } catch (failure) {
              if (mounted.current) setError(collaborationMessage(failure))
            } },
            retainDraft: () => {
              observer?.arm(); observer?.capture()
              return !cacheUnsafe && drafts.hasPending()
            },
            close: () => { observer?.dispose(); active = false; dispose(); drafts.close() },
          }
          current.current = next
          pendingClose.current = undefined
          setRecovery(undefined); setEditor(next)
        } catch (failure) { if (mounted.current) setError(collaborationMessage(failure)) }
      }
      let dispose = () => {}
      dispose = session.subscribe(() => {
        if (!active) return
        try { session.assertActive() }
        catch (failure) {
          active = false
          dispose()
          if (mounted.current) { setError(collaborationMessage(failure)); setLost(true) }
        }
      })
      if (!active) { dispose(); return }
      pendingClose.current = () => { active = false; dispose() }
      if (candidates.length) setRecovery({ drafts: candidates, open: finish, cancel: () => {
        pendingClose.current?.(); pendingClose.current = undefined; setRecovery(undefined)
      } })
      else finish(undefined, false)
    } catch (failure) {
      if (mounted.current) setError(collaborationMessage(failure))
    } finally {
      opening.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const Modal = editor?.module.VideoEditorModal
  return <>
    {trigger ? trigger(() => void start(), !!disabled || busy || !!editor || !!recovery) : <button type='button' disabled={disabled || busy || !!editor || !!recovery} aria-label='打开音视频剪辑' title='打开音视频剪辑'
      className='flex h-8 items-center rounded-lg px-2 text-sm hover:bg-white/10 disabled:opacity-50'
      onClick={() => void start()}>{busy ? '正在打开…' : '打开剪辑'}</button>}
    {error && <span role='alert' className='max-w-48 text-xs'>{error}</span>}
    {exportRecovery && <div role='alert' className='max-w-64 text-xs'>上次导出结果尚未确认，请先核对素材库和画布。
      <button type='button' onClick={async () => {
        try { await exportRecovery.discard(); setExportRecovery(undefined) }
        catch (failure) { setError(collaborationMessage(failure)) }
      }}>已核对，清除待核对记录</button>
    </div>}
    {recovery && createPortal(<div role='dialog' aria-label='恢复剪辑草稿' className='fixed inset-0 z-[10001] flex items-center justify-center bg-black/70'>
      <div className='max-w-md rounded-lg bg-[#262626] p-5 text-white'>
        <p>发现尚未保存的本地剪辑草稿。请核对各份草稿和云端工程。</p>
        {recovery.drafts.map((entry, index) => <div key={entry.key} className='mt-4'>
          <p>草稿 {index + 1} · {entry.draft.document.metadata.name} · {entry.matches ? '云端版本未变' : '云端版本已变化'}</p>
          <div className='flex flex-wrap gap-3'>
            {entry.matches && <button type='button' onClick={() => recovery.open(entry, true)}>恢复此草稿</button>}
            <button type='button' onClick={() => {
              const blob = new Blob([JSON.stringify(entry.draft)], { type: 'application/json' })
              const url = URL.createObjectURL(blob)
              const link = document.createElement('a'); link.href = url; link.download = 'canvas-video-draft.json'; link.click()
              URL.revokeObjectURL(url)
            }}>下载本地草稿</button>
            <button type='button' onClick={() => recovery.open(entry, false)}>丢弃此草稿并打开云端</button>
          </div>
        </div>)}
        <div className='mt-4 flex gap-3'>
          <button type='button' onClick={() => recovery.open(undefined, false)}>保留草稿并打开云端</button>
          <button type='button' onClick={recovery.cancel}>取消</button></div>
      </div>
    </div>, document.body)}
    {editor && createPortal(<div role='dialog' data-state='open' data-canvas-ignore-drop='true' aria-hidden='true' />, document.body)}
    {editor && Modal && <div onClick={event => event.stopPropagation()} onPointerDownCapture={() => editor.arm()}
      onKeyDownCapture={() => editor.arm()} onPointerDown={event => event.stopPropagation()}>
      <Modal canvasId={editor.session.canvasId} nodeId={editor.session.nodeId} bridge={editor.bridge}
        initialMedia={editor.session.initialMedia} theme={theme} onClose={close} />
      {error && createPortal(<div role='alert' className='fixed left-4 top-4 z-[10001] rounded bg-red-950 p-3 text-white'>{error}</div>, document.body)}
    </div>}
    {editor && saveFailure && createPortal(<div role='alertdialog' aria-label={copy.saveFailedTitle} className='fixed inset-0 z-[10002] flex items-center justify-center bg-black/70'>
      <div className='max-w-md rounded-lg bg-[#262626] p-5 text-white'>
        <p>{copy.saveFailedDescription}</p>
        <p role='alert'>{error}</p>
        <div className='mt-4 flex gap-3'>
          <button type='button' onClick={() => setSaveFailure(false)}>{copy.returnToEditor}</button>
          <button type='button' onClick={() => {
            try {
              if (!editor.retainDraft()) throw new CollaborationError('EDITOR_DRAFT_UNAVAILABLE', copy.draftUnavailable)
              close()
            } catch (failure) { setError(collaborationMessage(failure)) }
          }}>{copy.retainDraftAndClose}</button>
        </div>
      </div>
    </div>, document.body)}
    {editor && lost && createPortal(<div role='alertdialog' aria-label='剪辑编辑权已失效' className='fixed inset-0 z-[10002] flex items-center justify-center bg-black/70'>
      <div className='max-w-md rounded-lg bg-[#262626] p-5 text-white'>
        <p>剪辑编辑权已失效。当前编辑器保留为只读，本地草稿将在重新打开时供恢复。</p>
        <button type='button' onClick={close}>关闭编辑器</button>
      </div>
    </div>, document.body)}
    {editor && bootError && createPortal(<div role='alertdialog' aria-label='剪辑工程加载失败' className='fixed inset-0 z-[10002] flex items-center justify-center bg-black/70'>
      <div className='max-w-md rounded-lg bg-[#262626] p-5 text-white'>
        <p>剪辑工程加载失败，未向云端写入空工程。请关闭编辑器并在基线画布核对。</p>
        <button type='button' onClick={close}>关闭编辑器</button>
      </div>
    </div>, document.body)}
  </>
}
