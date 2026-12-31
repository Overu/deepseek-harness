/**
 * 从普通图片节点的持久化副本移除浏览器上传状态。File 写进 JSON 会变成 `{}`，回读后会挡住已保存的图片。
 * @param node 整个节点，或带有 data 的局部更新。
 * @param type 节点类型。局部更新省略 type 时，由调用方传入原节点类型。
 * @returns 移除 tempFile 后的快照或补丁副本。原对象保持不变，上传中的 File 和本地撤销历史仍可使用。
 */
export const stripImageNodeTempFile = <T extends { type?: string; data?: Record<string, unknown> }>(node: T, type = node.type): T => {
  if (type !== 'image' || node.data?.tempFile == null) return node

  const data = { ...node.data }
  delete data.tempFile
  return { ...node, data }
}
