import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { Node } from '@xyflow/react'
import { toast } from 'sonner'
import UploadModal from '@/components/canvasFlow/components/uploadControl/UploadModal'
import { getCanvasViewBinding } from '../canvas-service-binding'
import { collaborationMessage } from './error-message'
import type { CollaborationView, NodeEdit } from './view'
import { canvasUploadCopy, uploadCanvasMaterial, validateCanvasMedia } from './uploads'

const copy = {
  select: '从素材库选择',
  title: '选择素材',
  saving: '正在保存…',
  stale: '画布或节点编辑权已变化，请重新选择节点后重试',
  invalid: '素材地址无效，请选择其他素材',
} as const

/** Select an existing library item for the selected node without uploading or registering it. */
export function CollaborationLibraryPicker({
  view,
  node,
  children,
  className,
  allowLocal = false,
  label = copy.select,
}: {
  view: CollaborationView
  node: Node
  children?: ReactNode
  className?: string
  allowLocal?: boolean
  label?: string
}) {
  const state = useSyncExternalStore(view.subscribe, view.getState, view.getState)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const selection = useRef<{ id: string; actor: string; edit: NodeEdit } | undefined>(undefined)
  const inFlight = useRef(false)
  const upload = useRef<AbortController | null>(null)
  useEffect(() => () => { selection.current = undefined; upload.current?.abort() }, [])
  if (node.type !== 'image' && node.type !== 'video' && node.type !== 'audio') return null
  const kind = node.type
  const permitted =
    state.connected &&
    !state.nativePending &&
    state.canEdit &&
    state.locked &&
    state.selectedId === node.id &&
    !!view.material &&
    !!view.graph
  const openPicker = () => {
    if (!permitted || !view.graph) return
    try {
      const edit = view.graph.edit(node.id)
      edit.recordActivity()
      selection.current = { id: node.id, actor: state.actorUserId, edit }
      setOpen(true)
    } catch (error) {
      toast.error(collaborationMessage(error))
    }
  }
  const chooseLocal = async (file: File) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    const controller = new AbortController()
    upload.current = controller
    try {
      const current = view.getState()
      const captured = selection.current
      const binding = getCanvasViewBinding()
      if (!captured || captured.id !== node.id || current.actorUserId !== captured.actor || !current.connected || !current.canEdit ||
        !current.locked || current.selectedId !== captured.id || !view.graph || !captured.edit.isCurrent() ||
        !view.material || binding?.collaboration !== view) throw new Error(copy.stale)
      await view.material(captured.id, async (active) => {
        await validateCanvasMedia(kind, file)
        return uploadCanvasMaterial(binding.canvasId, captured.actor, captured.id, kind, file,
          () =>
            selection.current === captured &&
            captured.edit.isCurrent() &&
            getCanvasViewBinding()?.collaboration === view &&
            active(),
          controller.signal,
        )
      })
      selection.current = undefined
      setOpen(false)
    } catch (error) {
      if (!controller.signal.aborted) toast.error(collaborationMessage(error))
    } finally {
      if (upload.current === controller) upload.current = null
      inFlight.current = false
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const choose = async (url: string) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      const current = view.getState()
      const captured = selection.current
      const binding = getCanvasViewBinding()
      if (!captured || captured.id !== node.id || current.actorUserId !== captured.actor || !current.connected || !current.canEdit ||
        !current.locked || current.selectedId !== captured.id || !view.graph || !captured.edit.isCurrent() ||
        !view.material || binding?.collaboration !== view) throw new Error(copy.stale)
      let parsed: URL
      try { parsed = new URL(url) } catch { throw new Error(copy.invalid) }
      if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) throw new Error(copy.invalid)
      await view.material(captured.id, async (active) => {
        if (!active() || selection.current !== captured || getCanvasViewBinding()?.collaboration !== view) throw new Error(copy.stale)
        return url
      })
      selection.current = undefined
      setOpen(false)
    } catch (error) {
      toast.error(collaborationMessage(error))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return <>
    <button type='button' aria-label={label} title={label} disabled={!permitted || busy}
      className={className ?? 'flex h-8 items-center justify-center rounded-lg px-2 text-sm hover:bg-white/10 disabled:opacity-50'}
      onClick={openPicker}>{busy ? (allowLocal ? canvasUploadCopy.uploading : copy.saving) : children ?? label}</button>
    {open && <UploadModal visible allowLocal={allowLocal} accept={node.type} title={allowLocal ? '文件上传' : copy.title} maxSize={node.type === 'video' ? 200 : 20} onLocalFile={allowLocal ? chooseLocal : undefined}
      onCancel={() => { if (!inFlight.current) { selection.current = undefined; setOpen(false) } }} onOk={(url) => { void choose(url) }} />}
  </>
}
