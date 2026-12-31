import { useEffect, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { Archive } from 'lucide-react'
import { collaborationButtonClass } from './headerStyles'
import { canvasCollaborationCopy as text, canvasMembersCopy } from '../locales'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../legacy/src/components/ui/dialog'
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { CollaborationMenu } from './CollaborationMenu'
import { OnlineMembers } from './OnlineMembers'
import { collaborationMessage } from './error-message'
import { collaborationHeaderCopy as copy } from './headerCopy'
import type { CollaborationView } from './view'
import './collaboration-header.css'

/** Display the resident collaboration state without creating another runtime. */
export function NativeCollaborationControls({ collaboration, onManage }: {
  collaboration: CollaborationView
  onManage?: (section: 'members' | 'invite' | 'usage' | 'backup') => void
}) {
  const view = useSyncExternalStore(collaboration.subscribe, collaboration.getState, collaboration.getState)
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')
  const [confirmTakeover, setConfirmTakeover] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const shared = !view.isOwner || view.collaborationActive !== false
  useEffect(() => {
    if (view.parameterError) toast.error(view.parameterError)
  }, [view.parameterError])
  const needsReview = view.hasDraft && !view.saving && (!view.locked || view.conflict || !!view.message)
  useEffect(() => {
    if (needsReview) toast.warning(text.review)
  }, [needsReview])
  const action = (work: () => Promise<void>) => {
    if (retrying) return
    setRetrying(true)
    setError('')
    void work().catch((failure) => {
      const message = collaborationMessage(failure)
      setError(message)
      toast.error(message)
    }).finally(() => setRetrying(false))
  }
  const saveDraft = async () => {
    const { selectedId, draft, locked } = view
    if (!selectedId || draft === undefined) return
    if (!locked) await collaboration.select(selectedId)
    await collaboration.save(selectedId, draft)
  }
  const discardDraft = async () => {
    if (!view.selectedId) return
    collaboration.discard(view.selectedId)
    if (view.locked) await collaboration.release(view.selectedId)
  }
  return <>
    {shared && <OnlineMembers people={view.people} actor={view.actorUserId} connected={view.connected} synchronized={view.synchronized} />}
    <CollaborationMenu shared={shared} owner={view.isOwner} backup={!!collaboration.backup && !view.backupPermitted} onSelect={onManage}>
      {onManage && <DropdownMenuSeparator />}
      <DropdownMenuLabel className="font-normal text-neutral-400">
        {view.connected ? (view.canEdit || view.canDraft ? copy.editable : copy.readOnly) : copy.reconnecting}
      </DropdownMenuLabel>
      {view.takeoverAvailable && collaboration.takeOver && <DropdownMenuItem disabled={retrying} onSelect={() => setConfirmTakeover(true)}>
        {copy.takeover}
      </DropdownMenuItem>}
      {!view.isOwner && collaboration.leave && <DropdownMenuItem disabled={retrying} onSelect={() => setConfirmLeave(true)}>
        {view.leaveUncertain ? copy.leaveCheck : copy.leave}
      </DropdownMenuItem>}
      {!view.connected && !view.leaveUncertain && view.status !== 'connecting' && <DropdownMenuItem disabled={retrying} onSelect={() => action(collaboration.retry)}>{copy.retry}</DropdownMenuItem>}
      {view.hasDraft && <>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{text.draft}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => action(async () => {
          await navigator.clipboard.writeText(view.draft ?? '')
          toast.success(text.copied)
        })}>{text.copy}</DropdownMenuItem>
        {view.connected && !view.canEdit && !view.conflict && !view.saving &&
          <DropdownMenuItem disabled={retrying} onSelect={() => action(collaboration.retry)}>{text.inspect}</DropdownMenuItem>}
        {view.canEdit && !view.conflict && <DropdownMenuItem disabled={retrying || view.saving} onSelect={() => action(saveDraft)}>
          {view.locked ? text.save : text.acquire}
        </DropdownMenuItem>}
        <DropdownMenuItem disabled={retrying || view.saving} onSelect={() => action(discardDraft)}>{text.discard}</DropdownMenuItem>
      </>}
      {view.parameterDraft !== undefined && <>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => action(async () => {
          await navigator.clipboard.writeText(view.parameterDraft ?? '')
          toast.success(text.copied)
        })}>复制参数草稿</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => action(async () => {
          if (view.parameterDraft !== undefined) collaboration.graph?.discardParameters?.(view.parameterDraft)
        })}>放弃参数草稿</DropdownMenuItem>
      </>}
      {view.parameterError && <p role="alert" className="max-w-80 whitespace-normal break-words px-2 py-1.5 text-xs text-amber-200">{view.parameterError}</p>}
      {(error || view.message) && <p role="alert" className="max-w-80 whitespace-normal break-words px-2 py-1.5 text-xs text-amber-200">{error || view.message}</p>}
    </CollaborationMenu>
    {!view.isOwner && view.backupPermitted && collaboration.backup && onManage &&
      <button type="button" className={`${collaborationButtonClass} inline-flex items-center gap-2`} onClick={() => onManage('backup')}>
        <Archive size={16} aria-hidden />{canvasMembersCopy.backup}
      </button>}
    <Dialog open={confirmTakeover} onOpenChange={(open) => { if (!retrying) setConfirmTakeover(open) }}>
      <DialogContent className="max-w-md border-white/20 bg-neutral-800 text-white">
        <DialogTitle>{copy.takeoverTitle}</DialogTitle>
        <DialogDescription className="text-neutral-300">{copy.takeoverDescription}</DialogDescription>
        {error && <p role="alert" className="text-amber-200">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={retrying} onClick={() => setConfirmTakeover(false)} className="rounded-lg border border-white/20 px-3 py-2 text-sm disabled:opacity-50">{copy.cancel}</button>
          <button type="button" disabled={retrying || !view.takeoverAvailable} onClick={() => action(async () => {
            await collaboration.takeOver?.()
            setConfirmTakeover(false)
          })} className="rounded-lg border border-white/20 px-3 py-2 text-sm disabled:opacity-50">{copy.takeoverConfirm}</button>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog open={confirmLeave} onOpenChange={(open) => { if (!retrying) setConfirmLeave(open) }}>
      <DialogContent className="max-w-md border-white/20 bg-neutral-800 text-white">
        <DialogTitle>{view.leaveUncertain ? copy.leaveCheck : copy.leaveTitle}</DialogTitle>
        <DialogDescription className="text-neutral-300">{view.leaveUncertain ? copy.leaveCheckDescription : copy.leaveDescription}</DialogDescription>
        {error && <p role="alert" className="text-amber-200">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={retrying} onClick={() => setConfirmLeave(false)} className="rounded-lg border border-white/20 px-3 py-2 text-sm disabled:opacity-50">{copy.cancel}</button>
          <button type="button" disabled={retrying} onClick={() => action(async () => {
            if (view.leaveUncertain) await collaboration.resolveLeave?.()
            else await collaboration.leave?.()
            setConfirmLeave(false)
          })} className="rounded-lg border border-white/20 px-3 py-2 text-sm disabled:opacity-50">{view.leaveUncertain ? copy.leaveCheck : copy.leaveConfirm}</button>
        </div>
      </DialogContent>
    </Dialog>
  </>
}
