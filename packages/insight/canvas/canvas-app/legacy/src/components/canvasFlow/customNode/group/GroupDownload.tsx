import { Download, LoaderCircle } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Node } from '@xyflow/react'
import { toast } from 'sonner'
import { downloadFile, downloadFilesAsZip } from '@/utils'
import toolUtil from '../../utils/toolUtil'

export default function GroupDownload({ nodes }: { nodes: Node[] }) {
  const [downloading, setDownloading] = useState(false)
  const mediaFiles = useMemo(() => toolUtil.collectDownloadableMediaNodes(nodes), [nodes])
  const handleDownload = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (downloading || mediaFiles.length === 0) return
    try {
      setDownloading(true)
      if (mediaFiles.length === 1) {
        await downloadFile(mediaFiles[0].url, mediaFiles[0].filename)
      } else {
        await downloadFilesAsZip(mediaFiles)
      }
    } catch {
      toast.error('下载失败，请稍后重试')
    } finally {
      setDownloading(false)
    }
  }

  if (!mediaFiles.length) return null
  return <button type='button' title='下载' aria-label='下载' disabled={downloading} onClick={handleDownload}
    className='flex h-8 w-8 items-center justify-center rounded-lg hover:bg-fill transition-colors disabled:opacity-50'>
    {downloading ? <LoaderCircle size={20} className='animate-spin' /> : <Download size={20} />}
  </button>
}
