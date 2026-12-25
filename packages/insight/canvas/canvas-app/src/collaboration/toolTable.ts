import type { TableProtocol } from '@/components/canvasFlow/customNode/tool/storyboard/types'

/** Read a baseline storyboard table before passing it to its renderer and editor. */
export function readStoryboardTable(value: unknown): TableProtocol | undefined {
  if (!value || typeof value !== 'object' || !('columns' in value) || !('data' in value) || !('rowsHeight' in value)) return
  const table = value as TableProtocol
  if (!Array.isArray(table.columns) || !Array.isArray(table.data) || !Array.isArray(table.rowsHeight) ||
    table.columns.length > 99 || table.data.length > 99 || table.rowsHeight.length !== table.data.length ||
    table.columns.some(col => !col || typeof col.field !== 'string' || !col.field || ['__proto__', 'prototype', 'constructor'].includes(col.field) ||
      typeof col.title !== 'string' || typeof col.width !== 'number' || !Number.isFinite(col.width) || col.width <= 0) ||
    new Set(table.columns.map(col => col.field)).size !== table.columns.length ||
    table.rowsHeight.some(height => typeof height !== 'number' || !Number.isFinite(height) || height <= 0) ||
    table.data.some(row => !row || typeof row !== 'object' || Array.isArray(row) || Object.values(row).some(cell =>
      !cell || typeof cell !== 'object' || !['empty', 'text', 'image', 'video', 'audio'].includes(cell.type) || typeof cell.value !== 'string'))) return
  return structuredClone(table)
}
