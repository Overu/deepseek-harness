import { toast } from 'sonner'
import { collaborationMessage } from './error-message'

/** Let the user clear a pending export only after checking its material and canvas result. */
export function LocalExportRecoveryNotice({ recovery, onClear }: {
  recovery: { discard(): Promise<void> }
  onClear(): void
}) {
  return <div role='alert' className='rounded bg-[#262626] p-2 text-xs text-white'>
    上次导出尚未完成，请先核对素材库和画布。已登记的结果可以尝试使用相同文件继续。
    <button type='button' onClick={async () => {
      try { await recovery.discard(); onClear() }
      catch (error) { toast.error(collaborationMessage(error)) }
    }}>已核对，清除待核对记录</button>
  </div>
}
