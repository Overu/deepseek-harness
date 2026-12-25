import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ChangeEvent } from 'react'
import type { ReactNode } from 'react'
import type { Node } from '@xyflow/react'
import { toast } from 'sonner'
import { getCanvasViewBinding } from '../canvas-service-binding'
import { collaborationMessage } from './error-message'
import { canvasUploadAccept, canvasUploadCopy as copy, uploadCanvasMaterial, validateCanvasMedia, type CanvasMediaKind } from './uploads'
import type { CollaborationView, NodeEdit } from './view'

/** Upload into the selected media node through the shared collaboration session. */
export function CollaborationUpload({
  view,
  node,
  children,
  className,
}: {
  view: CollaborationView
  node: Node
  children?: ReactNode
  className?: string
}) {
  const state = useSyncExternalStore(view.subscribe, view.getState, view.getState)
  const input = useRef<HTMLInputElement>(null)
  const picker = useRef<NodeEdit | undefined>(undefined)
  const task = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => () => { task.current?.abort() }, [])
  if (node.type !== 'image' && node.type !== 'video' && node.type !== 'audio') return null
  const kind: CanvasMediaKind = node.type
  const occupied = Boolean(node.data.value)
  const label = occupied ? copy.replace[kind] : copy[kind]
  const enabled =
    !!view.graph &&
    !state.nativePending &&
    state.canEdit &&
    state.locked &&
    state.selectedId === node.id &&
    !busy &&
    !!view.material
  const openPicker = () => {
    if (!enabled || !view.graph) return
    try {
      picker.current = view.graph.edit(node.id)
      picker.current.recordActivity()
      input.current?.click()
    } catch (error) {
      toast.error(collaborationMessage(error))
    }
  }
  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    const original = picker.current
    picker.current = undefined
    if (!file || task.current) return
    if (!enabled || !original?.isCurrent()) {
      toast.error(copy.paused)
      return
    }
    const controller = new AbortController()
    task.current = controller
    setBusy(true)
    try {
      const binding = getCanvasViewBinding()
      if (!binding || binding.collaboration !== view || !view.material) throw new Error(copy.paused)
      await view.material(node.id, async (active) => {
        await validateCanvasMedia(kind, file)
        return uploadCanvasMaterial(
          binding.canvasId,
          state.actorUserId,
          node.id,
          kind,
          file,
          () => original.isCurrent() && active(),
          controller.signal,
        )
      })
    } catch (error) {
      if (!controller.signal.aborted) toast.error(collaborationMessage(error))
    } finally {
      if (task.current === controller) task.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return <>
    <input ref={input} type="file" accept={canvasUploadAccept[kind]} onChange={choose} hidden />
    <button type="button" aria-label={label} title={label} disabled={!enabled}
      className={className ?? 'flex h-8 items-center justify-center rounded-lg px-2 text-sm hover:bg-white/10 disabled:opacity-50'}
      onClick={openPicker}>{busy ? copy.uploading : children ?? label}</button>
  </>
}
