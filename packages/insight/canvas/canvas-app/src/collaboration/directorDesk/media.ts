const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]

export type DirectorDeskMediaKind = 'image' | 'video'

export async function prepareDirectorDeskMedia(blob: Blob, mimeType: string): Promise<{ file: File; kind: DirectorDeskMediaKind }> {
  if (!blob.size || blob.type !== mimeType) throw new Error('导出文件为空或媒体类型不一致')
  if (blob.size > 100 * 1024 * 1024) throw new Error('导演台导出文件不能超过 100 MB')
  const header = new Uint8Array(await blob.slice(0, 24).arrayBuffer())
  if (mimeType === 'image/png' && header.length >= 24 && PNG_SIGNATURE.every((byte, index) => header[index] === byte)) {
    const dimensions = new DataView(header.buffer)
    if (String.fromCharCode(...header.slice(12, 16)) !== 'IHDR' || !dimensions.getUint32(16) || !dimensions.getUint32(20)) {
      throw new Error('无法识别 PNG 尺寸')
    }
    return { file: new File([blob], 'director-desk.png', { type: mimeType }), kind: 'image' }
  }
  if (mimeType === 'video/mp4' && header.length >= 16 && String.fromCharCode(...header.slice(4, 8)) === 'ftyp') {
    return { file: new File([blob], 'director-desk.mp4', { type: mimeType }), kind: 'video' }
  }
  if (mimeType === 'video/webm') throw new Error('当前仅接受 MP4 视频，请使用支持 MP4 编码的浏览器，或先导出图片')
  throw new Error('导出内容不是有效的 PNG 或 MP4')
}
