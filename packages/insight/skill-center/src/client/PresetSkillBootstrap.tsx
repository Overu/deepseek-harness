/** One-time configured platform-skill reconciliation after the catalogue settles. */
import { useEffect, useRef, type ReactNode } from 'react'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { skillCatalogAddress } from './skill-catalog-resource.ts'
import type { SkillInstallationController } from './skill-installation-controller.ts'
import type { PlatformSkillSnapshot, SkillIdentity } from '../shared/skill-installation.ts'

/** Root-owned calls used to establish current configured installation eligibility. */
export interface PresetSkillBootstrapInjected {
  readonly installations: SkillInstallationController
  readonly claim: (this: void) => Promise<RemoteResult<boolean>>
  readonly listPendingPresets: (this: void, catalogue: readonly SkillIdentity[], signal?: AbortSignal) =>
  Promise<RemoteResult<readonly SkillIdentity[]>>
  readonly waitForInstallation: (this: void, identity: SkillIdentity, signal?: AbortSignal) => Promise<RemoteResult<PlatformSkillSnapshot>>
}

/**
 * Start a configured queue exactly once once the normal catalogue resource has settled.
 * @param props - Root resource hook and registered Host methods.
 * @returns no visible element; the independent progress overlay presents active work.
 */
export function PresetSkillBootstrap({ useResource, installations, claim, listPendingPresets, waitForInstallation }: PropsRuntime<'shell.overlay'>
  & InjectFace<PresetSkillBootstrapInjected>): ReactNode {
  const catalogue = useResource<'insight-skill-catalog'>(skillCatalogAddress(0, 'presets'))
  const started = useRef(false)
  useEffect(() => {
    if (started.current || catalogue.status === 'loading' || catalogue.status === 'none') return
    started.current = true
    void claim().then(async (result) => {
      if (!result.ok) { installations.reportFailure(); return }
      if (!result.value) return
      if (catalogue.status !== 'live' || catalogue.value === undefined) { installations.reportFailure(); return }
      await installations.installPresets({ pending: listPendingPresets, settled: waitForInstallation }, catalogue.value)
    }).catch(() => { installations.reportFailure() })
  }, [catalogue.status, catalogue.value, claim, installations, listPendingPresets, waitForInstallation])
  return null
}
