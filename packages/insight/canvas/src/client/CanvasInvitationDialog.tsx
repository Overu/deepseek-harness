import { useCallback, useSyncExternalStore } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CanvasInvitations } from './canvas-invitations.ts'

export const invitationNS = 'desktop-canvas-invitations'
export const invitationZh = {
  canvasReference: '协同画布（ID {id}）',
  draftHint: '打开后会将画布 ID 加入当前对话草稿。发送指令后，Agent 可按你的权限操作画布。',
  referenceFailed: '画布已打开，但暂时无法加入对话草稿。请在输入框可用后重新查看邀请并打开。',
  reopenFailed: '暂时无法重新打开画布，请核对其他已打开的画布视图和未保存的修改后重试。', reopenRetry: '重试打开画布',
  title: '画布协作邀请', close: '关闭', cancel: '取消', retry: '重新查看邀请',
  reading: '正在读取邀请…', invited: '{name} 邀请你加入协作', inviter: '画布拥有者',
  owner: '你是此画布的拥有者', member: '你已加入此协作画布', previouslyDeclined: '你曾拒绝此邀请，有效期内仍可接受。',
  editor: '可编辑', viewer: '可查看', execute: '可执行生成', backup: '可备份', expires: '邀请有效期至 {date}',
  accept: '接受并打开画布', decline: '拒绝邀请', enter: '打开画布', busy: '正在处理…',
  invalid: '邀请链接无效或已过期，请联系画布拥有者重新邀请。',
  account: '请确认当前客户端登录的账号，再重新查看邀请。',
  environment: '邀请链接与当前客户端的服务环境不一致，请切换到对应环境后重新打开。',
  unknown: '尚未确认操作结果，请重新查看邀请状态。',
  unavailable: '暂时无法读取邀请，请稍后重试。', openFailed: '暂时无法打开本地画布，请重新查看邀请后再打开。',
}
type Key = keyof typeof invitationZh
export const invitationEn: Record<Key, string> = {
  canvasReference: 'Shared canvas (ID {id})',
  draftHint: 'Opening the canvas adds its ID to your draft. Send instructions to let the agent work within your permissions.',
  referenceFailed: 'The canvas opened, but its ID could not be added to the draft. Check the invitation again when the composer is available.',
  reopenFailed: 'Check other open views of this canvas and any unsaved changes, then try again.', reopenRetry: 'Retry opening canvas',
  title: 'Canvas invitation', close: 'Close', cancel: 'Cancel', retry: 'Check invitation again',
  reading: 'Loading invitation…', invited: '{name} invited you to collaborate', inviter: 'The canvas owner',
  owner: 'You own this canvas', member: 'You already have access to this canvas',
  previouslyDeclined: 'You declined this invitation. You can still accept it before it expires.',
  editor: 'Can edit', viewer: 'Can view', execute: 'Can generate', backup: 'Can back up', expires: 'Expires {date}',
  accept: 'Accept and open canvas', decline: 'Decline invitation', enter: 'Open canvas', busy: 'Working…',
  invalid: 'This invitation is invalid or expired. Ask the owner for a new link.',
  account: 'Check which account is signed in, then check the invitation again.',
  environment: 'Switch to the service environment that issued this invitation and reopen the link.',
  unknown: 'The result is unconfirmed. Check the invitation status again.',
  unavailable: 'Unable to read the invitation. Try again later.', openFailed: 'Unable to open the local canvas. Check the invitation and try again.',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'desktop-canvas-invitations': Key }
}

/** Ask before changing membership. Closing or cancelling leaves the invitation unchanged.
 * @param props - Localized dialog and active invitation.
 * @returns The current invitation, or nothing outside the invitation flow.
 */
export function CanvasInvitationDialog({ invitations, t }: PropsLocale<typeof invitationNS> & { invitations: CanvasInvitations }) {
  const state = useSyncExternalStore(invitations.subscribe, invitations.getSnapshot, invitations.getSnapshot)
  const busy = state?.phase === 'accept' || state?.phase === 'decline'
  const close = useCallback(() => { if (!busy) invitations.close() }, [busy, invitations])
  const accept = useCallback(() => void invitations.respond('accept'), [invitations])
  const decline = useCallback(() => void invitations.respond('decline'), [invitations])
  if (!state) return null
  const details = 'details' in state ? state.details : undefined
  const joined = details?.relationship === 'OWNER' || details?.relationship === 'MEMBER'
  return <Modal open title={t('title')} closeLabel={t('close')} onClose={close} footer={<>
    <Button data-modal-autofocus disabled={busy} onClick={close}>{t('cancel')}</Button>
    {state.phase === 'error' && state.reason !== 'invalid' && state.reason !== 'environment' &&
      <Button variant="primary" onClick={invitations.retry}>{t('retry')}</Button>}
    {details?.relationship === 'PENDING' &&
      <Button variant="outline" disabled={busy} onClick={decline}>{t('decline')}</Button>}
    {details && <Button variant="primary" disabled={busy} onClick={accept}>
      {t(busy ? 'busy' : joined ? 'enter' : 'accept')}
    </Button>}
  </>}>
    {state.phase === 'reading' && <p role="status">{t('reading')}</p>}
    {state.phase === 'error' && <p role="alert">{t(state.reason)}</p>}
    {details && <div style={{ display: 'grid', gap: 10, overflowWrap: 'anywhere' }}>
      <span>{details.relationship === 'OWNER' ? t('owner') : details.relationship === 'MEMBER' ? t('member')
        : t('invited', { name: details.inviterDisplayName?.trim() || t('inviter') })}</span>
      <strong>{details.canvasName}</strong>
      <span>{t('draftHint')}</span>
      {!joined && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        <span>{t(details.permission === 'EDITOR' ? 'editor' : 'viewer')}</span>
        {details.canExecute && <span>{t('execute')}</span>}
        {details.canBackup && <span>{t('backup')}</span>}
      </div>}
      {details.relationship === 'DECLINED' && <span>{t('previouslyDeclined')}</span>}
      {!joined && <time dateTime={details.expiresAt}>{t('expires', { date: new Date(details.expiresAt).toLocaleString() })}</time>}
    </div>}
  </Modal>
}
