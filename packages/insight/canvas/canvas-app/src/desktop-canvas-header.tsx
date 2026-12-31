import { useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { shareCanvas } from '../legacy/src/api/workflow'
import { useFlowStore } from '../legacy/src/store/flowStore'
import { buildCanvasShareLink, copyCanvasShareLink } from './share-link'
import { canvasCollaborationCopy as copy } from './locales'
import DesktopCanvasPoints from './desktop-canvas-points'
import { getCanvasViewBinding } from './canvas-service-binding'
import { InvitationPanel, MembersPanel, UsagePanel } from './collaboration/members-panel'
import { CollaborationMenu } from './collaboration/CollaborationMenu'
import { NativeCollaborationControls } from './collaboration/NativeCollaborationControls'
import { MemberQuotaBadge } from './collaboration/MemberQuotaBadge'
import { BackupPanel } from './collaboration/BackupPanel'
import type { CollaborationView } from './collaboration/view'
import type { Collaborator } from './collaboration/members'
import { serializeCanvasGraph } from '../legacy/src/components/canvasFlow/utils/virtualGraph'

interface Props {
  id: string
  name: string
  thumbnailUrl: string
  ready: boolean
  allowShare?: boolean
}

function SharedCanvasPoints({ collaboration }: { collaboration: CollaborationView }) {
  const state = useSyncExternalStore(collaboration.subscribe, collaboration.getState, collaboration.getState)
  return state.isOwner ? <DesktopCanvasPoints /> : <MemberQuotaBadge collaboration={collaboration} />
}

function SharedTitle({ collaboration, name, ready, sharing, onShare }: {
  collaboration: CollaborationView
  name: string
  ready: boolean
  sharing: boolean
  onShare(): void
}) {
  const state = useSyncExternalStore(collaboration.subscribe, collaboration.getState, collaboration.getState)
  const [draft, setDraft] = useState(name)
  const cancel = useRef(false)
  const enabled = ready && state.canEdit && state.synchronized && !state.takeoverAvailable && !sharing
  if (!state.isOwner) return <span className="min-w-0 truncate text-sm text-white" title={name}>{name || copy.untitled}</span>
  return <>
    {collaboration.share && <button type="button" onClick={onShare} disabled={!enabled}
      className="h-8 shrink-0 rounded-lg bg-white/25 px-4 text-sm text-white backdrop-blur-md hover:bg-white/45 disabled:opacity-50">
      {sharing ? copy.sharing : copy.share}
    </button>}
    <input aria-label={copy.canvasName} value={draft} readOnly={!enabled || !collaboration.rename}
      className="nodrag min-w-0 truncate bg-transparent text-sm text-white" placeholder={copy.untitled}
      onChange={event => setDraft(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') cancel.current = true
        if (event.key === 'Escape' || event.key === 'Enter') event.currentTarget.blur()
      }}
      onBlur={() => {
        const discard = cancel.current
        cancel.current = false
        setDraft(name)
        if (discard || !enabled || !collaboration.rename || draft.trim() === name) return
        void collaboration.rename(name, draft).catch(() => toast.error(copy.renameFailed))
      }} />
  </>
}

export default function DesktopCanvasHeader({ id, name, thumbnailUrl, ready, allowShare = true }: Props) {
  const [sharing, setSharing] = useState(false)
  const [section, setSection] = useState<'members' | 'invite' | 'usage' | 'backup' | null>(null)
  const [usageSubject, setUsageSubject] = useState<Collaborator | null>(null)
  const [shareLink, setShareLink] = useState<string | null>(null)
  const shareInput = useRef<HTMLInputElement>(null)
  const binding = getCanvasViewBinding()
  const members = binding?.members
  const usage = binding?.usage
  const collaboration = binding?.collaboration

  const copyLink = async (link: string) => {
    if (await copyCanvasShareLink(link)) {
      toast.success('分享链接已复制到剪贴板')
    } else {
      shareInput.current?.select()
      toast.error('自动复制不可用，请手动复制下方链接')
    }
  }

  const handleShare = async () => {
    if (sharing || !ready || (!collaboration && !allowShare)) return
    const { canvasId, nodes, edges } = useFlowStore.getState()
    if (canvasId !== id) return

    setSharing(true)
    setShareLink(null)
    try {
      const origin = document.querySelector<HTMLMetaElement>('meta[name="desktop-canvas-web-origin"]')?.content
      if (collaboration) {
        if (!collaboration.share) return
        const link = buildCanvasShareLink(origin, await collaboration.share(thumbnailUrl))
        setShareLink(link)
        await copyLink(link)
        return
      }
      const prepared = nodes.map((item) => {
        const nextData = { ...item.data }
        if (item.data.taskInfo) nextData.taskInfo = { ...item.data.taskInfo, status: 'success' }
        if (item.data.storyboardInfo) nextData.storyboardInfo = { ...item.data.storyboardInfo, status: 'success' }
        return item.data.taskInfo || item.data.storyboardInfo ? { ...item, data: nextData } : item
      })
      const canvasData = serializeCanvasGraph(prepared, edges)
      const response = await shareCanvas({
        canvasId: id,
        canvasData: JSON.stringify(canvasData),
        canvasName: name,
        thumbnailUrl,
      })
      if (response.code !== 'SUCCESS') throw new Error('生成分享链接失败')
      const link = buildCanvasShareLink(origin, response.data?.code)
      setShareLink(link)
      await copyLink(link)
    } catch {
      toast.error(copy.shareFailed)
    } finally {
      setSharing(false)
    }
  }

  return <div className="pointer-events-none absolute inset-x-0 top-0 z-[10] p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="pointer-events-auto flex min-w-0 flex-[1_1_10rem] items-center" style={{ gap: 12 }}>
        {collaboration ? <SharedTitle
          key={name}
          name={name}
          collaboration={collaboration}
          ready={ready}
          sharing={sharing}
          onShare={handleShare}
        /> : <>
          {allowShare && <button type="button" onClick={handleShare} disabled={!ready || sharing}
            className="h-8 shrink-0 rounded-lg bg-white/25 px-4 text-sm text-white backdrop-blur-md hover:bg-white/45 disabled:cursor-not-allowed disabled:opacity-50">
            {sharing ? '分享中…' : '分享'}
          </button>}
          <span className="min-w-0 truncate text-sm text-white" title={name}>{name || copy.untitled}</span>
        </>}
      </div>
      <div className="pointer-events-auto ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
        {collaboration ? <NativeCollaborationControls
          collaboration={collaboration}
          onManage={
            members || usage || collaboration.backup
              ? (next) => {
                setUsageSubject(null); setSection(next)
              }
              : undefined
          }
        />
          : members && <CollaborationMenu disabled={!ready} onSelect={setSection} />}
        {collaboration ? <SharedCanvasPoints collaboration={collaboration} /> : <DesktopCanvasPoints />}
      </div>
    </div>
    {shareLink && <div className="pointer-events-auto mt-2 flex max-w-[min(28rem,calc(100vw-2rem))] items-center gap-2 rounded-lg bg-zinc-900/95 p-2 text-white shadow-lg nodrag">
      <input ref={shareInput} aria-label="画布分享链接" readOnly value={shareLink}
        onFocus={event => event.currentTarget.select()}
        onKeyDown={event => event.stopPropagation()}
        className="min-w-0 flex-1 rounded bg-zinc-800 px-2 py-1 text-xs text-white" />
      <button type="button" onClick={() => void copyLink(shareLink)}
        className="shrink-0 rounded bg-blue-600 px-2 py-1 text-xs hover:bg-blue-500">复制链接</button>
      <button type="button" aria-label="关闭分享链接" onClick={() => setShareLink(null)}
        className="shrink-0 px-1 text-sm text-white/70 hover:text-white">×</button>
    </div>}
    {members && section === 'invite' && <InvitationPanel members={members} onClose={() => setSection(null)} />}
    {members && section === 'members' && <MembersPanel members={members} onUsage={(member) => { setUsageSubject(member); setSection('usage') }} onClose={() => setSection(null)} />}
    {usage && section === 'usage' && <UsagePanel usage={usage} subject={usageSubject ?? undefined} onClose={() => setSection(null)} />}
    {collaboration?.backup && section === 'backup' && <BackupPanel collaboration={collaboration} name={name} onClose={() => setSection(null)} />}
  </div>
}
