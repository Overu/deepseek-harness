import type { OcrInfo } from '@/components/canvasFlow/utils/type'

const record = (item: unknown): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item)
const strings = (item: unknown): item is string[] => Array.isArray(item) && item.every(value => typeof value === 'string')

/** Existing OCR results may be JSON strings on older canvases. Only replacement text is writable. */
export function readOcr(info: unknown): OcrInfo | undefined {
  if (!record(info) || typeof info.taskId !== 'string' || !info.taskId || info.status !== 'success') return
  let result = info.result
  if (typeof result === 'string') {
    try { result = JSON.parse(result) } catch (error) {
      if (error instanceof SyntaxError) return
      throw error
    }
  }
  if (!record(result) || !strings(result.recTexts) || !strings(result.editTexts) ||
    result.recTexts.length !== result.editTexts.length) return
  const polygons = result.recPolys
  const recPolys = Array.isArray(polygons) && polygons.every(shape => Array.isArray(shape) &&
    shape.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))) ? polygons : []
  return { status: 'success', taskId: info.taskId, errorMsg: '', result: { recTexts: result.recTexts, editTexts: result.editTexts, recPolys } }
}
