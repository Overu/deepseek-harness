import { CollaborationError } from '../protocol'
import type { DirectorDeskProject } from './types'

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const keysOnly = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key))
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value)

function safeHandle(value: unknown) {
  return value === null || (record(value) && keysOnly(value, ['x', 'y']) && number(value.x) && number(value.y))
}

function safeCurves(value: unknown) {
  if (value === null) return true
  if (!record(value) || !keysOnly(value, ['version', 'encoding', 'fcurves', 'userKeys']) || value.version !== 1 ||
    value.encoding !== 'compact-v1' || !Array.isArray(value.fcurves)) return false
  const targets = new Set<string>()
  for (const curve of value.fcurves) {
    if (!record(curve) || !keysOnly(curve, ['id', 't', 'p', 'i', 'k']) || typeof curve.id !== 'string' ||
      !(typeof curve.t === 'string' || (Array.isArray(curve.t) && curve.t.length === 2 && curve.t[0] === 'node' && typeof curve.t[1] === 'string')) ||
      typeof curve.p !== 'string' || (curve.i !== undefined && !number(curve.i)) || !Array.isArray(curve.k)) return false
    const target = JSON.stringify([Array.isArray(curve.t) ? curve.t[1] : curve.t, curve.p, curve.i ?? 0])
    if (targets.has(target)) return false
    targets.add(target)
    for (const key of curve.k) {
      if (!Array.isArray(key) || key.length < 3 || key.length > 6 || !number(key[0]) || !number(key[1]) ||
        typeof key[2] !== 'string' || (key.length > 3 && typeof key[3] !== 'string') ||
        (key.length > 4 && !safeHandle(key[4])) || (key.length > 5 && !safeHandle(key[5]))) return false
    }
  }
  if (value.userKeys === undefined) return true
  if (!record(value.userKeys)) return false
  for (const [id, props] of Object.entries(value.userKeys)) {
    if (!id || !record(props) || !keysOnly(props, ['position', 'rotation', 'scale', 'lookAt', 'fov']) || !Object.keys(props).length) return false
    for (const keys of Object.values(props)) {
      if (!Array.isArray(keys) || !keys.length) return false
      for (const key of keys) {
        if (!record(key) || !keysOnly(key, ['id', 'frame', 'value', 'interpolation']) || typeof key.id !== 'string' ||
          !Number.isSafeInteger(key.frame) || !Array.isArray(key.value) || !key.value.every(number) ||
          !['smooth', 'ease-in-out', 'ease-in', 'ease-out', 'linear'].includes(String(key.interpolation))) return false
      }
    }
  }
  return true
}

/** Reject director projects whose stored fields cannot survive this editor's serialization. */
export function assertDirectorProjectSafe(value: unknown): asserts value is DirectorDeskProject {
  if (!record(value) || !keysOnly(value, ['document', 'curves']) || !record(value.document) ||
    typeof value.document.type !== 'string' || !record(value.document.content) || value.document.content.version !== 1 ||
    !Array.isArray(value.document.content.nodes) || !record(value.document.content.environment) || !safeCurves(value.curves))
    throw new CollaborationError('INVALID_PROTOCOL', '导演台工程格式不受支持或已损坏，请在基线画布中核对')
}
