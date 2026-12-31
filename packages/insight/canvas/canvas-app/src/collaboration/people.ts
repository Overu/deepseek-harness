// Baseline canvas 5d657882, shared by the online list and node lock badges.
import { CollaborationError, decimal } from './protocol'
import type { Decimal } from './protocol'

export interface CanvasPerson {
  userId: Decimal
  displayName: string
  avatarUrl: string | null
  connectionCount: number
}
export interface CanvasPeopleSnapshot {
  status: 'AVAILABLE' | 'UNAVAILABLE'
  userCount: number | null
  items: CanvasPerson[]
  nextCursor: Decimal | null
}
export const unavailablePeople = (): CanvasPeopleSnapshot => ({ status: 'UNAVAILABLE', userCount: null, items: [], nextCursor: null })
export const memberName = (userId: Decimal, name?: string) => name?.trim() || `成员 · ${userId.slice(-6)}`
// White labels meet 4.5:1 contrast, and adjacent user IDs do not get almost identical hues.
const memberColors = ['#15803d', '#1d4ed8', '#7c3aed', '#be123c', '#0f766e', '#c2410c', '#854d0e', '#a21caf', '#4338ca', '#9f1239']
export const memberColor = (userId: Decimal) => {
  let hash = 0
  for (const character of userId) hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  return memberColors[hash % memberColors.length]
}
function invalidPeople(): never {
  throw new CollaborationError('INVALID_PROTOCOL', '在线成员数据格式错误')
}

export function parsePeople(value: unknown): CanvasPeopleSnapshot {
  const input = value as CanvasPeopleSnapshot | undefined
  if (input?.status === 'UNAVAILABLE') return unavailablePeople()
  if (
    input?.status !== 'AVAILABLE' ||
    !Number.isInteger(input.userCount) ||
    input.userCount! < 0 ||
    input.userCount! > 512 ||
    !Array.isArray(input.items) ||
    input.items.length > 100
  )
    invalidPeople()
  const users = new Set<string>()
  const items = input.items.map((item) => {
    if (!item || typeof item !== 'object') invalidPeople()
    const userId = decimal(item.userId)
    if (
      users.has(userId) ||
      !Number.isInteger(item.connectionCount) ||
      item.connectionCount < 1 ||
      item.connectionCount > 512
    )
      invalidPeople()
    users.add(userId)
    return {
      userId,
      displayName: memberName(userId, typeof item.displayName === 'string' ? item.displayName.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 80) : undefined),
      avatarUrl: typeof item.avatarUrl === 'string' && /^https?:\/\//i.test(item.avatarUrl) ? item.avatarUrl : null,
      connectionCount: item.connectionCount,
    }
  })
  if (items.length > input.userCount!) invalidPeople()
  return { status: 'AVAILABLE', userCount: input.userCount, items, nextCursor: input.nextCursor === null ? null : decimal(input.nextCursor) }
}
