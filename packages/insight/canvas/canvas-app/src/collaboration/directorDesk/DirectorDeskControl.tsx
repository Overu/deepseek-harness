import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { createDirectorDeskHost } from './host'
import { prepareDirectorDeskMedia } from './media'
import type { DirectorDeskExport, DirectorDeskModule, DirectorDeskProject, DirectorDeskSession } from './types'

type Persist = (project: DirectorDeskProject) => Promise<void>
type Editor = { session: DirectorDeskSession; module: DirectorDeskModule }
type SaveApi = { session?: { ready: boolean; save(options: { captureCover: boolean }): Promise<string | undefined | null> } }

/** Open the baseline director editor with an injected collaboration session and module loader. */
export function DirectorDeskControl({ trigger, open, load, disabled }: {
  open(): Promise<DirectorDeskSession>
  load(): Promise<DirectorDeskModule>
  trigger?(start: () => void, busy: boolean): React.ReactNode
  disabled?: boolean
}) {
  const [editor, setEditor] = useState<Editor>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [exportRecovery, setExportRecovery] = useState<DirectorDeskSession['exportRecovery']>()
  const opening = useRef(false)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  async function start() {
    if (opening.current || disabled) return
    opening.current = true
    setLoading(true)
    setError('')
    try {
      const session = await open()
      session.assertActive()
      if (session.exportRecovery?.pending) {
        if (live.current) setExportRecovery(session.exportRecovery)
        return
      }
      const module = await load()
      session.assertActive()
      if (live.current) setEditor({ session, module })
    } catch (failure) {
      if (live.current) setError(failure instanceof Error ? failure.message : '导演台加载失败')
    } finally {
      opening.current = false
      if (live.current) setLoading(false)
    }
  }
  return <>
    {trigger ? trigger(() => void start(), !!disabled || loading || !!editor) : <button type='button' aria-label='打开3D导演台' disabled={disabled || loading}
      className='h-8 whitespace-nowrap rounded-lg px-2 text-sm hover:bg-white/10 disabled:opacity-50'
      onClick={() => void start()}>{loading ? '正在加载导演台…' : '打开导演台'}</button>}
    {!editor && error && <span role='alert' className='max-w-48 text-xs'>{error}</span>}
    {exportRecovery && <div role='alert' className='max-w-64 text-xs'>上次导出结果尚未确认，请先核对素材库和画布。
      <button type='button' onClick={async () => {
        try { await exportRecovery.discard(); setExportRecovery(undefined) }
        catch (failure) { setError(failure instanceof Error ? failure.message : '清除记录失败') }
      }}>已核对，清除待核对记录</button>
    </div>}
    {editor && <DirectorDeskDialog key={JSON.stringify([editor.session.canvasId, editor.session.nodeId])}
      editor={editor} onClose={() => setEditor(undefined)} />}
  </>
}

function DirectorDeskDialog({ editor, onClose }: { editor: Editor; onClose(): void }) {
  const { module, session } = editor
  const persistOverride = useRef<Persist | null>(null)
  const persisted = useRef(Boolean(session.initialProject))
  const [{ host, getProject }] = useState(() => createDirectorDeskHost(module, session.initialProject, async (project) => {
    session.assertActive()
    await (persistOverride.current ?? session.saveProject)(project)
    persisted.current = true
  }))
  const api = useRef<SaveApi | null>(null)
  const autoSave = useRef<Promise<void> | null>(null)
  const closing = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    const timer = window.setInterval(() => {
      const current = api.current?.session
      if (closing.current || autoSave.current || !current?.ready) return
      autoSave.current = current.save({ captureCover: false }).then((error) => {
        if (mounted.current) setMessage(error ? `自动保存失败：${error}` : '')
      }).catch((error) => {
        if (mounted.current) setMessage(error instanceof Error ? `自动保存失败：${error.message}` : '自动保存失败，请重试')
      }).finally(() => { autoSave.current = null })
    }, 30_000)
    return () => { mounted.current = false; window.clearInterval(timer) }
  }, [])

  async function saveSession(persist: Persist) {
    const current = api.current?.session
    if (!current?.ready) throw new Error('导演台工程尚未就绪')
    let saved = false
    persistOverride.current = async (project) => { await persist(project); saved = true }
    try {
      const error = await current.save({ captureCover: false })
      if (error) throw new Error(error)
      if (!saved) {
        const project = getProject()
        if (!project) throw new Error('导演台工程尚未就绪')
        await persist(project)
      }
    } finally { persistOverride.current = null }
  }
  async function saveAndExit() {
    if (closing.current) return
    closing.current = true
    setBusy(true); setMessage('')
    try {
      await autoSave.current
      session.assertActive()
      const current = api.current?.session
      if (!current?.ready) throw new Error('导演台工程尚未就绪')
      const error = await current.save({ captureCover: false })
      if (error) throw new Error(error)
      if (!persisted.current) {
        const project = getProject()
        if (!project) throw new Error('导演台工程尚未就绪')
        await session.saveProject(project)
      }
      onClose()
    } catch (error) {
      if (mounted.current) setMessage(error instanceof Error ? `保存失败：${error.message}` : '保存失败，请重试')
    } finally { closing.current = false; if (mounted.current) setBusy(false) }
  }
  async function exportAndClose(result: DirectorDeskExport) {
    if (closing.current) throw new Error('正在保存导演台')
    closing.current = true
    setBusy(true); setMessage('')
    try {
      await autoSave.current
      session.assertActive()
      const output = await prepareDirectorDeskMedia(result.blob, result.mimeType)
      session.assertActive()
      await saveSession(project => session.export(output, project))
      onClose()
    } catch (error) {
      if (mounted.current) setMessage(error instanceof Error ? error.message : '导出失败，请重试')
      throw error
    } finally { closing.current = false; if (mounted.current) setBusy(false) }
  }
  const Studio = module.DirectorDesk
  return <Dialog open>
    <DialogContent onPointerDownCapture={session.recordActivity} onKeyDownCapture={session.recordActivity}
      onInputCapture={session.recordActivity} onWheelCapture={session.recordActivity}
      className='inset-0 z-[10000] flex max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 sm:rounded-none'
      showCloseButton={false} onEscapeKeyDown={event => event.preventDefault()} onPointerDownOutside={event => event.preventDefault()}
      onKeyDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      <DialogDescription className='sr-only'>编辑场景并保存图片或视频结果。</DialogDescription>
      <div className='min-h-0 flex-1'>
        <Studio documentId={JSON.stringify([session.canvasId, session.nodeId])} host={host} locale='zh-CN'
          topbar={{ title: <DialogTitle className='shrink-0 whitespace-nowrap'>3D 导演台</DialogTitle>,
            className: 'border-divider! bg-popover! text-popover-foreground',
            actions: <>
              <span role='status' className='min-w-0 truncate text-sm text-muted-foreground' title={message}>{message}</span>
              <Button className='shrink-0' disabled={busy} onClick={() => void saveAndExit()}>{busy ? '保存中…' : '保存并退出'}</Button>
              <Button className='shrink-0' variant='ghost' disabled={busy} onClick={onClose}>取消并返回</Button>
            </> }}
          autoSaveIntervalMs={0} onReady={(value) => { api.current = value }} onExport={exportAndClose} />
      </div>
    </DialogContent>
  </Dialog>
}
