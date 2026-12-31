/** Chinese copy for the embedded Canvas account balance. */
export const canvasPointsCopy = {
  refresh: '刷新剩余赛点',
  retry: '刷新失败，重试',
} as const

/** Chinese copy for collaborative text editing. */
export const canvasCollaborationCopy = {
  cutEdge: '剪断连线',
  canvasName: '画布名称', share: '分享', sharing: '分享中…', untitled: '未命名画布',
  shareFailed: '分享结果未确认，请核对原操作', renameFailed: '画布名称未确认，请刷新核对',
  draft: '本地文本草稿',
  save: '保存草稿',
  acquire: '获取编辑权限并保存草稿',
  copy: '复制草稿',
  copied: '已复制草稿',
  review: '有未保存的文本，请在「协作」中核对草稿。',
  inspect: '核对保存结果',
  lockedByOther: '其他协作者正在编辑此节点，请在对方结束编辑后重试。',
  discard: '放弃草稿',
  failed: '操作失败，请重试',
} as const

/** Collaborator quota shown in place of a personal balance. */
export const canvasQuotaCopy = {
  loading: '读取中…', unavailable: '暂不可用', unlimited: '不限', scope: '协作画布',
  exhausted: '拥有者赛点不足，生成已暂停', label: '协作画布赛点额度：',
} as const

/** Chinese copy for managing canvas collaborators and invitation quotas. */
export const canvasMembersCopy = {
  menu: '协作', members: '成员管理', invite: '邀请协作者', usage: '赛点使用明细', backup: '画布备份', close: '关闭',
  description: '新成员可以共同编辑画布，生成时消耗你的赛点。',
  loading: '正在读取邀请配置…', loadingMembers: '正在读取成员…',
  failed: '操作失败，请重试', retry: '重试', empty: '还没有协作者',
  more: '加载更多', link: '邀请链接', copy: '复制链接', copied: '链接已复制',
  copyFailed: '无法自动复制，请选择下方链接手动复制', expiry: '链接有效至',
  expired: '链接已到期，请核对赛点限额后更新链接',
  quota: '新成员赛点限额', unlimitedHelp: '新成员可使用你的全部可用赛点。',
  quotaEdit: '设置赛点限额', mode: '限额类型', amount: '赛点上限',
  quotaHelp: '设为 0 时，成员无法发起生成。周期额度按北京时间重置。',
  save: '保存并更新链接', saving: '正在保存…', cancel: '取消',
  discardTitle: '放弃尚未生效的修改？', discardHelp: '放弃后仍使用原邀请链接及额度。',
  continueEditing: '继续编辑', discard: '放弃修改',
  updated: '配置已更新，请分享新链接', changed: '邀请链接已变化，请重新读取',
  refreshBalance: '重新读取余额', editor: '可编辑', viewer: '可查看',
  backupAllowed: '成员可备份画布', backupDenied: '成员不能备份画布',
  active: '已加入', pending: '待加入', initializing: '初始化中', revoked: '已移除',
  remove: '移出', removeTitle: '确认移出协作？', removeConfirm: '确认移出',
  removeHelp: '移出后，该成员无法继续访问此画布。历史消耗记录会保留。',
  memberQuota: '设置成员额度', memberQuotaHelp: '额度上限不能低于已使用和预占赛点之和。',
  quotaChanged: '成员额度已变化，请关闭后重新读取', quotaPreviewFailed: '无法读取所选周期用量，请重试',
  usedReserved: (used: number, reserved: number) => `已使用 ${used} · 已预占 ${reserved}`,
  unlimited: '无限额', lifetime: '固定累计额度', weekly: '每周额度', monthly: '每月额度',
} as const

/** Chinese copy for personal copies of collaborative canvases. */
export const canvasBackupCopy = {
  title: '备份到个人空间', description: '备份已保存的画布和关联素材，计入个人存储空间。已从节点移除的素材也会一起备份。',
  defaultName: '画布', suffix: '备份', name: '副本名称', fallback: '画布副本', original: '原备份尚待确认，请先查询原请求',
  loading: '正在确认备份…', confirm: '确认结果', query: '查询原备份', retry: '继续原备份', create: '备份到我的空间',
  unavailable: '当前不能开始新备份，请确认权限并完成画布同步',
  source: (name: string, version: string) => `备份：${name} · 版本 ${version}`,
  target: (id: string) => ` 副本画布编号 ${id}`,
} as const

/** Project-save recovery actions shared by the desktop editor controls. */
export const canvasEditorCopy = {
  saveFailedTitle: '剪辑工程未保存',
  saveFailedDescription: '剪辑工程尚未保存到云端。可以返回编辑器重试，或保留本地草稿后关闭。',
  returnToEditor: '返回编辑器',
  retainDraftAndClose: '保留草稿并关闭',
  draftUnavailable: '本地草稿尚未保存，请返回编辑器核对素材后重试',
} as const
