/** Root overlay retaining platform-skill installation progress across navigation. */
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { SkillInstallProgressModal } from './SkillInstallProgressModal.tsx'
import type { SkillInstallationController } from './skill-installation-controller.ts'

/** Props injected by the root skill-center client registration. */
export type SkillInstallOverlayInjected = Pick<SkillInstallationController, 'cancel'> & {
  readonly hooks: Pick<SkillInstallationController['hooks'], 'active' | 'presets'>
}

/** Render the active root-owned installation, if any. */
export function SkillInstallOverlay({ useActive, usePresets, cancel, t }: PropsRuntime<'shell.overlay'>
  & PropsLocale<'insight.skillCenter'> & InjectFace<SkillInstallOverlayInjected>): ReactNode {
  const active = useActive(value => value)
  const presets = usePresets(value => value)
  if (active === null && presets === null) return null
  return <SkillInstallProgressModal updating={active?.updating ?? false} progress={active?.progress ?? null}
    cancelling={presets?.cancelling === true || active?.cancelling === true}
    cancellable={active?.admitted ?? true} {...presets === null ? {} : { presets }} t={t} onCancel={cancel} />
}
