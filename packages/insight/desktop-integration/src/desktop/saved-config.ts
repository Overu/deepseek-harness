/** YAML node operations shared by account configuration migrations. */
import { isAlias, isScalar, visit, type Document, type Scalar, type YAMLMap } from 'yaml'

/** Cordis loader expression tag. */
export const JS_TAG = 'tag:yaml.org,2002:js'

/**
 * Resolve a saved node against its own document.
 * @param value - Original node.
 * @param document - Document containing the anchors.
 * @returns Resolved value or undefined for a missing node.
 */
export function resolveNode(value: unknown, document: Document): unknown {
  return isAlias(value) ? value.resolve(document) : value
}

/**
 * Unwrap a scalar, including one stored by reference.
 * @param value - Original node.
 * @param document - Document containing the anchors.
 * @returns Resolved value or undefined for a missing node.
 */
export function scalarValue(value: unknown, document: Document): unknown {
  const node = resolveNode(value, document)
  return isScalar(node) ? node.value : node
}

/**
 * Read a mapping value without losing its YAML tag or anchor.
 * @param map - Mapping being accessed.
 * @param key - Mapping key.
 * @param document - Document containing the anchors.
 * @returns Resolved value or undefined for a missing node.
 */
export function field(map: YAMLMap, key: string, document: Document): unknown {
  return map.items.find(pair => scalarValue(pair.key, document) === key)?.value
}

/**
 * Replace the value without rewriting the original key.
 * @param map - Mapping being accessed.
 * @param key - Mapping key.
 * @param value - Replacement node.
 * @param document - Document containing the anchors.
 */
export function setField(map: YAMLMap, key: string, value: unknown, document: Document): void {
  const pair = map.items.find(item => scalarValue(item.key, document) === key)
  if (pair === undefined) map.set(key, value)
  else pair.value = value
}

/** Snapshot aliases before changing an anchored config map; nested field values are untouched.
 * @param document - Document containing the anchors.
 * @param config - Anchored value about to change.
 */
export function preserveMapAliases(document: Document, config: YAMLMap): void {
  if (config.anchor === undefined) return
  visit(config, {
    Alias(_key, alias) {
      if (alias.resolve(document) === config) throw new Error('Insight config must not contain a recursive alias')
    },
  })
  visit(document, {
    Alias(_key, alias) {
      if (alias.resolve(document) !== config) return
      const snapshot = config.clone() as YAMLMap
      delete snapshot.anchor
      return snapshot
    },
  })
}

/** Keep other consumers of an anchored JavaScript expression on its original expression.
 * @param document - Document containing the anchors.
 * @param config - Anchored value about to change.
 */
export function preserveScalarAliases(document: Document, config: Scalar): void {
  if (config.anchor === undefined) return
  visit(document, {
    Alias(_key, alias) {
      if (alias.resolve(document) !== config) return
      const snapshot = config.clone() as Scalar
      delete snapshot.anchor
      return snapshot
    },
  })
}
