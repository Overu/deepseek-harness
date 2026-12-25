import type { QuotaMode } from './members'
import { canvasMembersCopy as copy } from '../locales'

/** Validate quota values against the owner's current available points. */
export function quotaError(mode: QuotaMode, input: string, balance: number | null): string {
  if (mode === 'UNLIMITED') return ''
  const value = Number(input)
  if (!input.trim() || !Number.isSafeInteger(value) || value < 0) return '额度需要填写非负整数'
  if (balance === null) return '暂时无法获取拥有者可用赛点，请稍后重试'
  if (value > balance) return `额度不能超过拥有者当前可用赛点（${balance.toLocaleString()} 赛点）`
  return ''
}

export const quotaLabels: Record<QuotaMode, string> = {
  UNLIMITED: copy.unlimited,
  LIFETIME: copy.lifetime,
  WEEKLY: copy.weekly,
  MONTHLY: copy.monthly,
}
