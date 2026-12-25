import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import HistoryUpload from '../../../components/uploadControl/HistoryUpload'
import { getCanvasViewBinding } from '../../../../../../../src/canvas-service-binding'
import { collaborationMessage } from '../../../../../../../src/collaboration/error-message'
import { validateCanvasMaterialUrl } from '../../../../../../../src/collaboration/nativeMedia'
import { canvasUploadAccept, canvasUploadCopy, uploadCanvasMaterial, validateCanvasMedia, type CanvasMediaKind } from '../../../../../../../src/collaboration/uploads'
import type { CollaborationView, NodeEdit } from '../../../../../../../src/collaboration/view'
import type { JsonObject } from '../../../../../../../src/collaboration/protocol'
import type { CellLocation, TableProtocol } from './types'

export type StoryboardMaterialSelection = {
  location: CellLocation
  kind: CanvasMediaKind
  table: TableProtocol
  edit: NodeEdit
  actor: string
}

/** Keep one cell selection tied to its original graph revision and node grant. */
export function StoryboardMaterialDialog({ view, nodeId, selection, close }: {
  view: CollaborationView
  nodeId: string
  selection: StoryboardMaterialSelection
  close(): void
}) {
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef(false)
  const abort = useRef(new AbortController())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => abort.current.abort(), [])
  const active = () => {
    const state = view.getState()
    return !abort.current.signal.aborted && getCanvasViewBinding()?.collaboration === view && state.actorUserId === selection.actor &&
      state.connected && state.canEdit && state.locked && state.selectedId === nodeId && selection.edit.isCurrent()
  }
  const apply = async (resolveUrl: () => Promise<string>) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      if (!active()) throw new Error(canvasUploadCopy.paused)
      const url = validateCanvasMaterialUrl(await resolveUrl())
      if (!active()) throw new Error(canvasUploadCopy.paused)
      const table = structuredClone(selection.table)
      const row = table.data[selection.location.rowIndex]
      if (!row || !table.columns.some(column => column.field === selection.location.field)) throw new Error('单元格已变化，请重新选择')
      row[selection.location.field] = { type: selection.kind, value: url }
      await selection.edit.save({ type: 'configureTool', id: nodeId, table: JSON.parse(JSON.stringify(table)) as JsonObject })
      if (!abort.current.signal.aborted) close()
    } catch (cause) {
      if (!abort.current.signal.aborted) setError(collaborationMessage(cause))
    } finally {
      pending.current = false
      if (!abort.current.signal.aborted) setBusy(false)
    }
  }
  const upload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    void apply(async () => {
      await validateCanvasMedia(selection.kind, file)
      if (!active()) throw new Error(canvasUploadCopy.paused)
      const binding = getCanvasViewBinding()
      if (!binding || binding.collaboration !== view) throw new Error(canvasUploadCopy.paused)
      return uploadCanvasMaterial(binding.canvasId, selection.actor, nodeId, selection.kind, file, active, abort.current.signal)
    })
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !pending.current) close() }}>
    <DialogContent data-canvas-ignore-drop='true' className='max-w-[1000px] bg-[#262626] h-[75vh] w-screen flex flex-col'>
      <DialogTitle>选择素材</DialogTitle>
      <input ref={input} type='file' accept={canvasUploadAccept[selection.kind]} onChange={upload} hidden />
      <button type='button' disabled={busy} onClick={() => input.current?.click()} className='h-8 self-start rounded-lg px-3 text-sm text-white hover:bg-white/10 disabled:opacity-50'>
        {busy ? canvasUploadCopy.uploading : canvasUploadCopy[selection.kind]}
      </button>
      {error && <p role='alert' className='text-sm text-red-300'>{error}</p>}
      <div className='min-h-0 flex-1'><HistoryUpload type={selection.kind} onSelect={(url) => { void apply(async () => url) }} /></div>
    </DialogContent>
  </Dialog>
}
