/** Isolate Computer Use overrides before App Boot migrates the selected bundle. */
import { isAlias, isMap, isScalar, isSeq, parseDocument, type Scalar, type Document, type Node, type YAMLMap } from 'yaml'
import { field, JS_TAG, preserveMapAliases, preserveScalarAliases, resolveNode, scalarValue, setField } from './saved-config.ts'

function override(text: string) {
  const document: Document = parseDocument<Node>(text, {
    customTags: [{ tag: JS_TAG, resolve: (value: string) => value }],
  })
  const error = document.errors[0] ?? document.warnings[0]
  if (error !== undefined) throw error
  if (!isSeq(document.contents)) throw new Error('Insight Computer Use patch must be a YAML sequence')
  const row = document.contents.items.findLast((item) => {
    if (!isMap(item) || scalarValue(field(item, 'id', document), document) !== 'ui-cua') return false
    const name = scalarValue(field(item, 'name', document), document)
    return (name === undefined || name === '@deepseek-ai/dsh-cua') && field(item, 'config', document) !== undefined
  })
  if (!isMap(row)) return undefined
  const original = field(row, 'config', document)
  const config = resolveNode(original, document)
  if (!isMap(config) && !isScalar(config)) return undefined
  if (isAlias(original)) {
    // YAML's clone preserves the node class, but its declaration returns the base class.
    const copy = config.clone() as YAMLMap | Scalar
    delete copy.anchor
    setField(row, 'config', copy, document)
    return { document, row, changed: true }
  }
  if (isMap(config)) preserveMapAliases(document, config)
  else preserveScalarAliases(document, config)
  return { document, row, changed: config.anchor !== undefined }
}

/**
 * Keep shared YAML anchors unchanged and make the migration target visible to the profile reader.
 * @param text - Original Desktop patch.
 * @returns Patch with an independent configuration for the migrated row.
 */
export function prepareCuaProfile(text: string): string {
  const entry = override(text)
  if (entry === undefined) return text
  const { document, row } = entry
  let changed = entry.changed
  for (const key of ['id', 'name']) {
    const value = field(row, key, document)
    if (!isAlias(value)) continue
    setField(row, key, scalarValue(value, document), document)
    changed = true
  }
  return changed ? String(document) : text
}
