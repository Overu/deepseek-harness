/** Chinese copy for the collaborative canvas header. */
export const collaborationHeaderCopy = {
  person: '人', unavailable: '在线成员暂不可用', reconnecting: '正在恢复连接',
  connecting: '连接中', synchronized: '已同步', synchronizing: '同步中…',
  online: '在线', collaborators: '协作者', me: '（我）', leave: '退出协作',
  editable: '当前可编辑', readOnly: '当前为只读状态', retry: '重试连接',
  takeover: '在此页面继续编辑', takeoverTitle: '在此页面继续编辑？',
  takeoverDescription: '继续后，同一账号在其他端的编辑会话将失效。请先确认其他端已保存需要保留的修改。',
  createConflict: '同一账号已在其他端编辑', takeoverCreate: '接管并新增节点',
  createExpired: '画布或编辑会话已变化，请重新新增节点',
  takeoverConfirm: '确认继续编辑', cancel: '取消',
  leaveConfirm: '确认退出', leaveTitle: '确认退出协作？', leaveCheck: '核对退出状态',
  leaveDescription: '退出后将无法继续访问此画布，画布和其他成员的内容会保留。请先保存或保留本地修改。',
  leaveCheckDescription: '退出结果尚未确认。即使目前仍有访问权限，原退出请求仍可能生效，请稍后再次核对。',
  count: (count: number | null) => `${count} 人在线`,
  inspect: (label: string, sync: string) => `查看协作者：${label}，${sync}`,
} as const
