import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../legacy/src/components/ui/dialog'
import { copyMessage, type CopyRecord } from './copies'
import { collaborationMessage } from './error-message'
import { canvasBackupCopy as copy } from '../locales'
import type { CollaborationView } from './view'

const button = 'rounded-lg border border-white/20 px-3 py-2 text-sm text-white hover:bg-white/10 disabled:opacity-50'

/** Resolve the original backup request before allowing a new one. */
export function BackupPanel({ collaboration, name, onClose }: { collaboration: CollaborationView; name: string; onClose(): void }) {
  const state = useSyncExternalStore(collaboration.subscribe, collaboration.getState, collaboration.getState)
  const [record, setRecord] = useState<CopyRecord | null>(null)
  const [title, setTitle] = useState(`${(name || copy.defaultName).slice(0, 200)} · ${copy.suffix}`)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [readFailed, setReadFailed] = useState(false)
  const mounted = useRef(false)
  const pending = useRef(false)
  const backup = collaboration.backup!
  useEffect(() => {
    mounted.current = true
    try { setRecord(backup.current()) }
    catch (failure) { setReadFailed(true); setError(collaborationMessage(failure)) }
    return () => { mounted.current = false }
  }, [backup])
  const perform = async (kind: 'create' | 'query' | 'retry') => {
    if (pending.current || readFailed || (kind === 'create' && (!state.backupAvailable || !title.trim()))) return
    pending.current = true; setBusy(true); setError('')
    try {
      const current = backup.current() ?? (kind === 'create' ? backup.prepare(title) : null)
      if (!current) return
      setRecord(current)
      const result = await backup.resolve(current, kind === 'retry', kind === 'create' || (kind === 'retry' && !current.result))
      if (mounted.current) setRecord(result)
    } catch (failure) { if (mounted.current) setError(collaborationMessage(failure)) }
    finally { pending.current = false; if (mounted.current) setBusy(false) }
  }
  const dismiss = () => {
    if (!record || pending.current) return
    try { backup.dismiss(record); setRecord(null); setError('') }
    catch (failure) { setError(collaborationMessage(failure)) }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-xl overflow-y-auto rounded-xl border-white/20 bg-neutral-800 p-6 text-white">
      <DialogTitle>{copy.title}</DialogTitle>
      <DialogDescription className="text-neutral-300">{copy.description}</DialogDescription>
      {!record && <label className="grid gap-2 text-sm">{copy.name}
        <input aria-label={copy.name} className="rounded-lg border border-white/20 bg-neutral-900 px-3 py-2 text-white" maxLength={255} value={title} disabled={busy || readFailed} onChange={event => setTitle(event.target.value)} />
      </label>}
      {record && <p>{copy.source(record.intent.name || copy.fallback, record.intent.expectedCanvasVersion)}</p>}
      {record?.result && <p role="status">{copyMessage(record.result)}{record.result.targetCanvasId && copy.target(record.result.targetCanvasId)}</p>}
      {record && !record.result && <p>{copy.original}</p>}
      {busy && <p role="status">{copy.loading}</p>}
      {error && <p role="alert" className="text-amber-200">{error}</p>}
      {record ? <div className="flex flex-wrap justify-end gap-2">
        {record.result && ['DONE', 'FAILED'].includes(record.result.status)
          ? <button type="button" className={button} disabled={busy} onClick={dismiss}>{copy.confirm}</button>
          : <>
            <button type="button" className={button} disabled={busy} onClick={() => void perform('query')}>{copy.query}</button>
            {(!record.result || ['RETRY', 'REVIEW'].includes(record.result.status)) && <button type="button" className={button}
              disabled={busy || (!record.result && !state.backupAvailable)} onClick={() => void perform('retry')}>{copy.retry}</button>}
          </>}
      </div> : <button type="button" className={button} disabled={busy || readFailed || !state.backupAvailable || !title.trim()} onClick={() => void perform('create')}>{copy.create}</button>}
      {!state.backupAvailable && !record && <p>{copy.unavailable}</p>}
    </DialogContent>
  </Dialog>
}
