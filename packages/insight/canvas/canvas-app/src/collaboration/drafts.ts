import type { Json, JsonObject } from './protocol'
const object = (value: Json | undefined): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value)

/** Recursive object merge, with null preserved as a value, matching the server patch. */
export function mergePatch(base: JsonObject, patch: JsonObject): JsonObject {
  let result = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    result = { ...result, [key]: object(value) && object(base[key]) ? mergePatch(base[key], value) : structuredClone(value) }
  }
  return result
}
