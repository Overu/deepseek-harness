/** Preserve Insight's historical image defaults in saved profile overrides before Host startup. */
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit, type Document, type Node, type Scalar, type YAMLMap } from 'yaml'

const JS_TAG = 'tag:yaml.org,2002:js'
const NORMALIZATION_DEFAULTS = {
  normalizedImageMaxPixels: 16_777_216,
  normalizedImageMaxBytes: 52_428_800,
} as const
const CONFIG_EXPRESSION_MARKER = '/* insight image defaults v1 */ '

/** Completes saved attachment overrides while the desktop profile owner holds its preparation lock. */
export class InsightImageConfiguration {
  /** @param dshHome - Active account's Harness home whose patch applies after its desktop profile. */
  constructor(private readonly dshHome: string) {}

  /**
   * Supply historical defaults only where a saved config would replace the product bundle defaults.
   * Empty profiles continue to inherit the bundle; explicit normalization values and other rows remain unchanged.
   * @param profileDir - Initialized Insight desktop profile, locked by its caller before the Host starts.
   */
  async prepare(profileDir: string): Promise<void> {
    for (const path of [join(profileDir, 'cordis.patch.yml'), join(this.dshHome, 'cordis.patch.yml')]) {
      let target: string
      try { target = await realpath(path) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      await withFileLock(target, () => this.preparePatch(target))
    }
  }

  private async preparePatch(path: string): Promise<void> {
    let text: string
    try { text = await readFile(path, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    const document: Document = parseDocument<Node>(text, {
      customTags: [{ tag: JS_TAG, resolve: (value: string) => value }],
    })
    const error = document.errors[0] ?? document.warnings[0]
    if (error !== undefined) throw error
    if (document.contents === null) return
    if (!isSeq(document.contents)) throw new Error('Insight profile patch must be a YAML sequence')
    let changed = false
    for (const patch of document.contents.items) {
      if (!isMap(patch) || field(patch, 'insert', document) !== undefined
        || scalarValue(field(patch, 'id', document), document) !== 'attachment-local') continue
      const name = scalarValue(field(patch, 'name', document), document)
      if (name !== undefined && name !== '@deepseek-ai/dsh-attachment-local') continue
      const original = field(patch, 'config', document)
      const config = resolveNode(original, document)
      if (isMap(config)) {
        const missing = Object.entries(NORMALIZATION_DEFAULTS).filter(([key]) =>
          scalarValue(field(config, key, document), document) == null)
        const expressions = Object.entries(NORMALIZATION_DEFAULTS).filter(([key]) => {
          const value = resolveNode(field(config, key, document), document)
          return isScalar(value) && value.tag === JS_TAG && typeof value.value === 'string'
            && !value.value.startsWith(fieldMarker(key))
        })
        if (missing.length === 0 && expressions.length === 0) continue
        // Collection.clone preserves the concrete collection class, but its declaration returns the base class.
        const target = isAlias(original) ? config.clone() as YAMLMap : config
        if (isAlias(original)) {
          delete target.anchor
          setField(patch, 'config', target, document)
        } else {
          preserveMapAliases(document, target)
        }
        for (const [key, value] of missing) {
          const previous = field(target, key, document)
          if (isScalar(previous)) preserveScalarAliases(document, previous)
          setField(target, key, value, document)
        }
        for (const [key, fallback] of expressions) {
          const current = field(target, key, document)
          const value = resolveNode(current, document)
          if (!isScalar(value) || typeof value.value !== 'string') continue
          // NodeBase.clone preserves the scalar class while declaring only NodeBase.
          const updated = isAlias(current) ? value.clone() as Scalar : value
          if (isAlias(current)) {
            delete updated.anchor
            setField(target, key, updated, document)
          } else {
            preserveScalarAliases(document, updated)
          }
          updated.value = `${fieldMarker(key)}((value) => value == null ? ${String(fallback)} : value)((\n${value.value}\n))`
        }
        changed = true
      } else if (isScalar(config) && config.tag === JS_TAG && typeof config.value === 'string') {
        if (config.value.startsWith(CONFIG_EXPRESSION_MARKER)) continue
        const target = isAlias(original) ? config.clone() as Scalar : config
        if (isAlias(original)) {
          delete target.anchor
          setField(patch, 'config', target, document)
        } else {
          preserveScalarAliases(document, target)
        }
        target.value = configExpression(config.value)
        changed = true
      } else if (isScalar(config) && config.value === null) {
        preserveScalarAliases(document, config)
        setField(patch, 'config', document.createNode(NORMALIZATION_DEFAULTS), document)
        changed = true
      }
    }
    if (changed) await writeFileAtomic(path, String(document), { mode: 0o600 })
  }
}

function resolveNode(value: unknown, document: Document): unknown {
  return isAlias(value) ? value.resolve(document) : value
}

function scalarValue(value: unknown, document: Document): unknown {
  const node = resolveNode(value, document)
  return isScalar(node) ? node.value : node
}

function field(map: YAMLMap, key: string, document: Document): unknown {
  return map.items.find(pair => scalarValue(pair.key, document) === key)?.value
}

function setField(map: YAMLMap, key: string, value: unknown, document: Document): void {
  const pair = map.items.find(item => scalarValue(item.key, document) === key)
  if (pair === undefined) map.set(key, value)
  else pair.value = value
}

/** Snapshot aliases before changing an anchored config map; nested field values are untouched. */
function preserveMapAliases(document: Document, config: YAMLMap): void {
  if (config.anchor === undefined) return
  visit(config, {
    Alias(_key, alias) {
      if (alias.resolve(document) === config) throw new Error('Insight image config must not contain a recursive alias')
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

/** Keep other consumers of an anchored JavaScript expression on its original expression. */
function preserveScalarAliases(document: Document, config: Scalar): void {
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

function configExpression(source: string): string {
  const defaults = Object.entries(NORMALIZATION_DEFAULTS).map(([key, fallback]) =>
    `if (config.${key} == null) config.${key} = ${String(fallback)};`)
  return `${CONFIG_EXPRESSION_MARKER}((value) => { if (value != null && (typeof value !== 'object' || Array.isArray(value))) return value; const config = { ...value }; ${defaults.join(' ')} return config; })((\n${source}\n))`
}

function fieldMarker(key: string): string {
  return `/* insight ${key} default v1 */ `
}
