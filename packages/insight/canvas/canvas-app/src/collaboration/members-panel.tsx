import { useEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../legacy/src/components/ui/dialog'
import { usePointStore } from '../../legacy/src/store/pointStore'
import { copyCanvasShareLink } from '../share-link'
import { canvasMembersCopy as copy } from '../locales'
import { collaborationMessage as message } from './error-message'
import { quotaError, quotaLabels } from './quota'
import type { CollaborationMembers, Collaborator, CollaboratorQuota, InvitationLink, QuotaMode, UsagePage } from './members'

const button = 'rounded-lg border border-white/20 px-3 py-2 text-sm text-white hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50'
const field = 'min-w-0 rounded-lg border border-white/20 bg-neutral-900 px-3 py-2 text-sm text-white'

/** Show the baseline invitation options and preserve unsaved quota edits. */
export function InvitationPanel({ members, onClose }: { members: CollaborationMembers; onClose(): void }) {
  const [link, setLink] = useState<InvitationLink | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editing, setEditing] = useState(false)
  const [discard, setDiscard] = useState<'overview' | 'close' | null>(null)
  const [mode, setMode] = useState<QuotaMode>('UNLIMITED')
  const [limit, setLimit] = useState('')
  const [now, setNow] = useState(Date.now)
  const mounted = useRef(false)
  const saving = useRef(false)
  const lastSave = useRef<{ signature: string; requestId: string } | null>(null)
  const point = usePointStore(state => state.point)
  const pointLoading = usePointStore(state => state.pointLoading)
  const balanceReady = usePointStore(state => state.lastSuccessAt !== null && !state.pointError)
  const refreshBalance = usePointStore(state => state.actions.refreshUserPoint)

  useEffect(() => {
    mounted.current = true
    let active = true
    setBusy(true); setError('')
    void Promise.resolve().then(async () => {
      if (!active) return
      try {
        const result = await members.currentInvitation()
        if (!active) return
        setLink(result)
        members.watch()
      } catch (failure) {
        if (active) setError(message(failure))
      } finally {
        if (active) setBusy(false)
      }
    })
    return () => { active = false; mounted.current = false }
  }, [members, attempt])

  const expiresAt = link ? Date.parse(link.expiresAt) : 0
  const expired = !!link && !(expiresAt > now)
  useEffect(() => {
    setNow(Date.now())
    if (expiresAt <= Date.now()) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(expiresAt - Date.now(), 2147483647))
    return () => window.clearTimeout(timer)
  }, [expiresAt])
  const validation = editing ? quotaError(mode, limit, balanceReady && !pointLoading ? point : null) : ''
  const dirty = !!link && editing && (mode !== link.quotaMode || (mode !== 'UNLIMITED' && (!limit.trim() || Number(limit) !== link.limitPoints)))
  const leave = (destination: 'overview' | 'close') => {
    if (busy || saving.current) return
    if (dirty) setDiscard(destination)
    else if (destination === 'close') onClose()
    else setEditing(false)
  }
  const startEdit = () => {
    if (!link) return
    setMode(link.quotaMode); setLimit(String(link.limitPoints ?? '')); setEditing(true)
    setError(''); setNotice('')
    void refreshBalance({ reason: 'display' })
  }
  const save = async () => {
    if (!link || (!dirty && !expired) || validation || saving.current) return
    saving.current = true
    setBusy(true); setError('')
    try {
      const settings = { quotaMode: mode, limitPoints: mode === 'UNLIMITED' ? null : Number(limit), canBackup: link.canBackup, expectedInvitationId: link.invitationId }
      const signature = JSON.stringify(settings)
      if (lastSave.current?.signature !== signature) lastSave.current = { signature, requestId: crypto.randomUUID() }
      const result = await members.invite({ ...settings, requestId: lastSave.current.requestId })
      if (!mounted.current) return
      setLink(result); lastSave.current = null; setEditing(false); setNotice(copy.updated)
      members.watch()
    } catch (failure) {
      if (!mounted.current) return
      if (failure && typeof failure === 'object' && 'code' in failure && failure.code === 'INVITATION_CHANGED') {
        setLink(null); setEditing(false); setNotice(copy.changed); setAttempt(value => value + 1)
      } else setError(message(failure))
    } finally {
      saving.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const copyLink = async () => {
    if (!link || Date.parse(link.expiresAt) <= Date.now()) return
    const copied = await copyCanvasShareLink(link.inviteUrl)
    if (mounted.current) { setError(copied ? '' : copy.copyFailed); setNotice(copied ? copy.copied : '') }
  }
  return <Dialog open onOpenChange={(open) => { if (!open) { if (discard) setDiscard(null); else leave('close') } }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-xl overflow-y-auto rounded-xl border-white/20 bg-neutral-800 p-6 text-white">
      <DialogTitle>{discard ? copy.discardTitle : editing ? copy.quotaEdit : copy.invite}</DialogTitle>
      <DialogDescription className="text-neutral-300">{discard ? copy.discardHelp : copy.description}</DialogDescription>
      {discard ? <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={button} onClick={() => setDiscard(null)}>{copy.continueEditing}</button>
        <button type="button" className={button} onClick={() => { setEditing(false); setError(''); setDiscard(null); if (discard === 'close') onClose() }}>{copy.discard}</button>
      </div> : <>
        {error && <p role="alert" className="text-amber-200">{error}</p>}
        {notice && <p role="status" className="text-neutral-300">{notice}</p>}
        {!link ? busy ? <p role="status">{copy.loading}</p> :
          <button type="button" className={button} onClick={() => setAttempt(value => value + 1)}>{copy.retry}</button>
          : editing ? <>
            <label className="grid gap-2 text-sm">{copy.mode}
              <select
                aria-label={copy.mode}
                className={field}
                value={mode}
                disabled={busy}
                onChange={event => setMode(event.target.value as QuotaMode)}
              >
                {(Object.keys(quotaLabels) as QuotaMode[]).map(value => <option key={value} value={value}>{quotaLabels[value]}</option>)}
              </select>
            </label>
            {mode !== 'UNLIMITED' && <>
              <label className="grid gap-2 text-sm">{copy.amount}
                <input aria-label={copy.amount} className={field} type="number" min="0" step="1" value={limit} disabled={busy} onChange={event => setLimit(event.target.value)} />
              </label>
              <p className="text-sm text-neutral-300">{copy.quotaHelp}</p>
              {validation && <p role="status" className="text-sm text-amber-200">{validation}</p>}
              {!balanceReady && !pointLoading && <button type="button" className={button} onClick={() => void refreshBalance({ reason: 'manual' })}>{copy.refreshBalance}</button>}
            </>}
            {mode === 'UNLIMITED' && <p className="text-sm text-neutral-300">{copy.unlimitedHelp}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={button} disabled={busy} onClick={() => leave('overview')}>{copy.cancel}</button>
              <button type="button" className={button} disabled={busy || (!dirty && !expired) || !!validation} onClick={() => void save()}>{busy ? copy.saving : copy.save}</button>
            </div>
          </> : <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/20 p-4">
              <div><p className="text-sm text-neutral-300">{copy.quota}</p>
                <p>{quotaLabels[link.quotaMode]}{link.quotaMode !== 'UNLIMITED' && link.limitPoints != null && ` · ${link.limitPoints} 赛点`}</p>
                {link.quotaMode === 'UNLIMITED' && <p className="text-sm text-neutral-300">{copy.unlimitedHelp}</p>}
                <p className="text-sm text-neutral-300">{link.canBackup ? copy.backupAllowed : copy.backupDenied}</p>
              </div>
              <button type="button" className={button} onClick={startEdit}>{copy.quotaEdit}</button>
            </div>
            {expired ? <p role="status">{copy.expired}</p> : <>
              <div className="flex flex-wrap gap-2">
                <input aria-label={copy.link} className={`${field} flex-1`} readOnly value={link.inviteUrl} onFocus={event => event.currentTarget.select()} />
                <button type="button" className={button} onClick={() => void copyLink()}>{copy.copy}</button>
              </div>
              <p className="text-sm text-neutral-300">{copy.expiry} {new Date(link.expiresAt).toLocaleString('zh-CN')}</p>
            </>}
          </>}
      </>}
    </DialogContent>
  </Dialog>
}

function MemberQuotaEditor({ members, member, onClose, onSaved, onBusyChange }: {
  members: CollaborationMembers
  member: Collaborator
  onClose(): void
  onSaved(): void
  onBusyChange(busy: boolean): void
}) {
  const [quota, setQuota] = useState<CollaboratorQuota | null>(null)
  const [preview, setPreview] = useState<CollaboratorQuota | null>(null)
  const [mode, setMode] = useState<QuotaMode>('UNLIMITED')
  const [limit, setLimit] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const pending = useRef(false)
  const point = usePointStore(state => state.point)
  const pointLoading = usePointStore(state => state.pointLoading)
  const balanceReady = usePointStore(state => state.lastSuccessAt !== null && !state.pointError)
  const refreshBalance = usePointStore(state => state.actions.refreshUserPoint)
  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setQuota(null)
    void refreshBalance({ reason: 'display' })
    void members.quota!(member.userId).then((result) => {
      if (active) { setQuota(result); setMode(result.quotaMode); setLimit(String(result.limitPoints ?? '')) }
    }).catch((failure) => { if (active) setError(message(failure)) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [members, member, attempt, refreshBalance])
  useEffect(() => {
    let active = true
    setPreview(null)
    if (!quota) return () => { active = false }
    if (mode === 'UNLIMITED' || mode === quota.quotaMode) {
      setLoading(false); setError('')
      return () => { active = false }
    }
    setLoading(true); setError('')
    void members.quota!(member.userId, { targetQuotaMode: mode, invitationId: member.invitationId }).then((result) => {
      if (active) setPreview(result)
    }).catch(() => { if (active) setError(copy.quotaPreviewFailed) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [members, member, quota, mode])
  const usage = mode === 'UNLIMITED' || mode === quota?.quotaMode ? quota : preview
  const amount = Number(limit)
  const validation = !quota || !usage ? '' : usage.version !== quota.version ? copy.quotaChanged :
    mode !== 'UNLIMITED' && Number.isSafeInteger(amount) && amount < usage.usedPoints + usage.reservedPoints
      ? `额度上限不能低于已用与预占之和（${usage.usedPoints + usage.reservedPoints} 赛点）`
      : quotaError(mode, limit, balanceReady && !pointLoading ? point : null)
  const save = async () => {
    if (!quota || !usage || validation || loading || pending.current) return
    pending.current = true; setBusy(true); onBusyChange(true); setError('')
    try {
      await members.updateQuota!(member, mode, mode === 'UNLIMITED' ? null : amount, quota.version)
      onSaved()
    } catch (failure) { setError(message(failure)) }
    finally { pending.current = false; setBusy(false); onBusyChange(false) }
  }
  return <>
    <DialogTitle>{copy.memberQuota} · {member.displayName || member.userId}</DialogTitle>
    <DialogDescription className="text-neutral-300">{copy.memberQuotaHelp}</DialogDescription>
    {error && <p role="alert" className="text-amber-200">{error}</p>}
    {loading && <p role="status">{copy.loading}</p>}
    {!quota && !loading && <button type="button" className={button} onClick={() => setAttempt(value => value + 1)}>{copy.retry}</button>}
    {quota && <>
      <label className="grid gap-2 text-sm">{copy.mode}
        <select
          className={field}
          aria-label={copy.mode}
          value={mode}
          disabled={busy}
          onChange={event => setMode(event.target.value as QuotaMode)}
        >
          {(Object.keys(quotaLabels) as QuotaMode[]).map(value => <option key={value} value={value}>{quotaLabels[value]}</option>)}
        </select>
      </label>
      {mode !== 'UNLIMITED' && <label className="grid gap-2 text-sm">{copy.amount}
        <input className={field} aria-label={copy.amount} type="number" min="0" step="1" value={limit} disabled={busy} onChange={event => setLimit(event.target.value)} />
      </label>}
      {usage && <p className="text-sm text-neutral-300">{copy.usedReserved(usage.usedPoints, usage.reservedPoints)}</p>}
      {validation && <p role="status" className="text-sm text-amber-200">{validation}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={button} disabled={busy} onClick={onClose}>{copy.cancel}</button>
        <button type="button" className={button} disabled={busy || loading || !usage || !!validation} onClick={() => void save()}>{busy ? copy.saving : '保存'}</button>
      </div>
    </>}
  </>
}

/** List and manage collaborators through the owner's authenticated view. */
export function MembersPanel({
  members,
  onClose,
  onUsage,
}: {
  members: CollaborationMembers
  onClose(): void
  onUsage?(member: Collaborator): void
}) {
  const [items, setItems] = useState<Collaborator[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [editing, setEditing] = useState<Collaborator | null>(null)
  const [removing, setRemoving] = useState<Collaborator | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [removeUncertain, setRemoveUncertain] = useState(false)
  const mounted = useRef(false)
  const pending = useRef(false)
  const load = async (next?: string) => {
    if (pending.current) return
    pending.current = true; setBusy(true); setError('')
    try {
      const result = await members.list(next)
      if (!mounted.current) return
      setItems(previous => next ? [...previous, ...result.items] : result.items)
      setCursor(result.nextCursor)
    } catch (failure) { if (mounted.current) setError(message(failure)) }
    finally { pending.current = false; if (mounted.current) setBusy(false) }
  }
  useEffect(() => {
    mounted.current = true
    void Promise.resolve().then(() => { if (mounted.current) void load() })
    return () => { mounted.current = false }
  }, [members, attempt])
  const status = (item: Collaborator) => item.status === 'PENDING' ? copy.pending :
    item.status === 'INITIALIZING' ? copy.initializing : item.status === 'REVOKED' ? copy.revoked : copy.active
  const remove = async () => {
    if (!removing || actionBusy || removeUncertain || !members.remove) return
    setActionBusy(true); setError('')
    try { await members.remove(removing.userId); setRemoving(null); setAttempt(value => value + 1) }
    catch (failure) { setRemoveUncertain(true); setError(`${message(failure)}，请返回并重新读取成员后再操作`) }
    finally { setActionBusy(false) }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !actionBusy) onClose() }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-xl overflow-y-auto rounded-xl border-white/20 bg-neutral-800 p-6 text-white">
      {editing && members.quota && members.updateQuota ? <MemberQuotaEditor
        members={members}
        member={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null); setAttempt(value => value + 1)
        }}
        onBusyChange={setActionBusy}
      /> : removing ? <>
        <DialogTitle>{copy.removeTitle}</DialogTitle>
        <DialogDescription className="text-neutral-300">{removing.displayName || removing.userId} · {copy.removeHelp}</DialogDescription>
        {error && <p role="alert" className="text-amber-200">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={button} disabled={actionBusy} onClick={() => { setRemoving(null); setError(''); if (removeUncertain) setAttempt(value => value + 1); setRemoveUncertain(false) }}>{copy.cancel}</button>
          <button type="button" className={button} disabled={actionBusy || removeUncertain} onClick={() => void remove()}>{copy.removeConfirm}</button>
        </div>
      </> : <>
        <DialogTitle>{copy.members}</DialogTitle>
        <DialogDescription className="text-neutral-300">{copy.description}</DialogDescription>
        {error && <p role="alert" className="text-amber-200">{error}</p>}
        {busy && <p role="status">{copy.loadingMembers}</p>}
        {!busy && !items.length && !error && <p>{copy.empty}</p>}
        <ul className="divide-y divide-white/10">
          {items.map(item => <li key={item.userId} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <span>{item.displayName || item.userId}</span>
            <span className="text-sm text-neutral-300">{item.permission === 'EDITOR' ? copy.editor : copy.viewer} · {status(item)}</span>
            {item.status && item.status !== 'REVOKED' && <span className="flex gap-2">
              {item.quotaReady && members.quota && members.updateQuota && <button type="button" className={button} onClick={() => setEditing(item)}>{copy.memberQuota}</button>}
              {members.remove && <button type="button" className={button} onClick={() => { setError(''); setRemoving(item) }}>{copy.remove}</button>}
            </span>}
            {members.usage && onUsage && <button type="button" className={button} onClick={() => onUsage(item)}>{copy.usage}</button>}
          </li>)}
        </ul>
        {error && <button type="button" className={button} onClick={() => setAttempt(value => value + 1)}>{copy.retry}</button>}
        {cursor && <button type="button" className={button} disabled={busy} onClick={() => void load(cursor)}>{copy.more}</button>}
      </>}
    </DialogContent>
  </Dialog>
}

/** Show point transactions for the current account or the owner's selected member. */
export function UsagePanel({ usage, subject, onClose }: { usage: NonNullable<CollaborationMembers['usage']>; subject?: Collaborator; onClose(): void }) {
  const [page, setPage] = useState<UsagePage | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const generation = useRef(0)
  const pending = useRef<number | null>(null)
  const load = async (cursor?: string) => {
    const current = generation.current
    if (pending.current === current) return
    pending.current = current; setBusy(true); setError('')
    try {
      const result = await usage(subject?.userId, cursor)
      if (current !== generation.current) return
      setPage(previous =>
        cursor && previous
          ? {
            ...result,
            items: [...new Map([...previous.items, ...result.items].map(item => [item.record_id, item])).values()],
          }
          : result,
      )
    } catch (failure) { if (current === generation.current) setError(message(failure)) }
    finally { if (pending.current === current) pending.current = null; if (current === generation.current) setBusy(false) }
  }
  useEffect(() => {
    generation.current++
    void load()
    return () => { generation.current++ }
  }, [usage, subject?.userId, attempt])
  const labels = { RESERVED: '处理中', SETTLED: '已结算', REFUNDED: '已退回', PARTIAL_SETTLED: '部分结算' } as const
  const time = (value: string | null) => !value || !Number.isFinite(Date.parse(value)) ? '时间未知' :
    new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(value))
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-2xl overflow-y-auto rounded-xl border-white/20 bg-neutral-800 p-6 text-white">
      <DialogTitle>{copy.usage}{subject ? ` · ${subject.displayName || subject.userId}` : ''}</DialogTitle>
      <DialogDescription className="text-neutral-300">明细来自任务扣退记录，处理中赛点会随结算更新。</DialogDescription>
      {busy && <p role="status">正在读取赛点明细…</p>}
      {error && <p role="alert" className="text-amber-200">{error}</p>}
      {page && !page.items.length && !busy && <p>当前范围暂无赛点使用记录</p>}
      {page && page.items.length > 0 && <div className="overflow-x-auto" role="region" aria-label={copy.usage} tabIndex={0}>
        <table className="w-full min-w-[36rem] text-left text-sm"><thead><tr><th>时间（北京时间）</th><th>操作者</th><th>任务</th><th>状态</th><th>已使用</th><th>已预占</th><th>已退回</th></tr></thead>
          <tbody>{page.items.map(item => <tr key={item.record_id}><td>{time(item.created_at)}</td><td>{item.actor_display_name}</td>
            <td>{item.task_type === 'CANVAS_WORKFLOW' ? '工作流' : item.task_type === 'CANVAS_EXTERNAL' ? '画布工具' : '任务'} · {item.task_id?.slice(-8) || '—'}</td>
            <td>{labels[item.state]}</td>
            <td>{item.used_points}</td>
            <td>{item.reserved_points}</td>
            <td>{item.refunded_points}</td>
          </tr>,
          )}
          </tbody>
        </table>
      </div>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => setAttempt(value => value + 1)}>{copy.retry}</button>
        {page?.next_cursor && <button type="button" className={button} disabled={busy} onClick={() => void load(page.next_cursor!)}>{copy.more}</button>}
      </div>
    </DialogContent>
  </Dialog>
}
