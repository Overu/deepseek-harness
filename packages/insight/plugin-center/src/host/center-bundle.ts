/** The profile declaration, installed package and Loader entry have independent lifetimes. */
import { CENTER_NAME } from './plugin-center-api.ts'
import type { CenterArtifact, CenterStore } from './center-state.ts'

interface Bundle {
  name: string
  installed: boolean
  availability: string
  enabled: boolean
  source?: string
  version?: string
  error?: object
  readOnlyReason?: string
  rows: readonly { rowId: string; moduleName: string; entryId?: string }[]
}

interface Change {
  application: string
  error?: { code: string }
}

export interface CenterManager {
  listBundles(options: { names: string[] }): Promise<readonly Bundle[]>
  listPlugins(): Promise<readonly {
    entryId: string
    moduleName: string
    enabled: boolean
    fiberPhase: string | null
    diagnostic?: string
  }[]>
  removeBundle(name: string): Promise<Change>
  cancelInstall(requestId: string): Promise<unknown>
  installBundle(spec: string, options: {
    expected: { name: string; version: string }
    enabled: true
    saveExact: true
    requestId: string
  }): Promise<Change>
}

export interface CenterLocal {
  kind: 'missing' | 'broken' | 'active' | 'disabled' | 'unknown'
  version: string | undefined
  source: string | undefined
}

/** Only a definite load error is repairable. A missing live entry may still be loading. */
export async function inspectCenter(manager: CenterManager): Promise<CenterLocal> {
  const item = (await manager.listBundles({ names: [CENTER_NAME] })).find(row => row.name === CENTER_NAME)
  const local = { version: item?.version, source: item?.source?.replace(/^file:/u, '') }
  if (!item) return { ...local, kind: 'missing' }
  if (item.readOnlyReason || item.availability === 'installation') return { ...local, kind: 'unknown' }
  if (!item.enabled) return { ...local, kind: 'disabled' }
  if (item.availability === 'missing' || item.error) return { ...local, kind: 'broken' }
  const row = item.rows.find(entry => entry.rowId === 'insight-enterprise-plugin-center' && entry.moduleName === CENTER_NAME)
  if (row?.entryId === undefined) return { ...local, kind: 'unknown' }
  const plugin = (await manager.listPlugins()).find(entry => entry.entryId === row.entryId && entry.moduleName === CENTER_NAME)
  if (!plugin) return { ...local, kind: 'unknown' }
  if (!plugin.enabled) return { ...local, kind: 'disabled' }
  if (plugin.fiberPhase === 'failed' || plugin.diagnostic) return { ...local, kind: 'broken' }
  return { ...local, kind: plugin.fiberPhase === 'active' ? 'active' : 'unknown' }
}

function requiresRestart(result: Change): boolean {
  if (result.error || !['applied', 'restart-required'].includes(result.application)) {
    throw new Error('Center installation failed')
  }
  return result.application === 'restart-required'
}

/** DSH requires unloading the old bundle first under HMR. Without HMR it must be replaced in place. */
export async function replaceCenter(manager: CenterManager, store: CenterStore, target: CenterArtifact,
  local: CenterLocal, hot: boolean, operationId: string, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  let restart = false
  if (hot && local.kind !== 'missing') restart = requiresRestart(await manager.removeBundle(CENTER_NAME))
  signal.throwIfAborted()
  const cancel = (): void => {
    // The install promise is authoritative if DSH has already started enabling the bundle.
    void manager.cancelInstall(operationId).catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const result = await manager.installBundle(store.path(target), {
      expected: { name: CENTER_NAME, version: target.pluginVersion }, enabled: true, saveExact: true, requestId: operationId,
    })
    return requiresRestart(result) || restart
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
