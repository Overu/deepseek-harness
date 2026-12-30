import SendButton from '@/components/canvasFlow/components/promptControl/SendButton'
import { useSharedToolQuote } from './useSharedToolQuote'
import type { NativeToolSession } from './nativeToolRun'

const blockText: Record<string, string> = {
  MEMBER_QUOTA_EXCEEDED: '当前成员额度不足，请联系拥有者调整',
  INSUFFICIENT_BALANCE: '画布拥有者的赛点余额不足',
}

/** Display the shared image-layer price and submit only against the displayed quote.
 * @param props - The prepared layer document identity, availability and editor session factory.
 * @returns A send control with the current price or a retry action.
 */
export function SharedImageLayerRunControl({ quoteKey, disabled, open }: {
  quoteKey: string
  disabled: boolean
  open(): Promise<NativeToolSession>
}) {
  const { displayed, loading, busy, error, submit, retry } = useSharedToolQuote({ quoteKey, enabled: !disabled, open })
  const reason = displayed && !displayed.can_submit
    ? blockText[displayed.block_reason ?? ''] ?? '当前报价不可提交，请重新试算'
    : error || undefined
  const retryPrice = error && !disabled && !loading && !busy
    ? <button type='button' className='text-xs underline' onClick={(event) => { event.stopPropagation(); retry() }}>重新试算</button>
    : <span aria-label='暂无报价'>—</span>
  return <div className='flex items-center justify-end gap-2'>
    <SendButton isExcute={busy} allowSend={!disabled && !busy && !loading && displayed?.can_submit === true}
      caculatePoint={displayed?.discounted_points ?? 0} originalPoint={displayed?.discount_applied ? displayed.original_points : undefined}
      pointLoading={loading} collaborationPrice={!displayed && !loading ? retryPrice : undefined}
      disabledReason={reason} onClick={() => void submit()} />
  </div>
}
