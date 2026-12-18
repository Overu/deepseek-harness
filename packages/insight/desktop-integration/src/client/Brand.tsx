/** Insight branding occupants for the DSH brand slots. */
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { HeroBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import mark from './assets/brand-mark.svg'
import css from './Brand.module.css'

/** Render the Insight brand mark at the size and geometry requested by its host slot. */
export function InsightBrandMark({ size }: SidebarBrandMarkOwnerProps & Partial<HeroBrandMarkOwnerProps>) {
  return <span className={css.mark} style={{ width: size, height: size }}><img src={mark} alt="" /></span>
}

/** Render the welcome-page mark with its hover animation. */
export function InsightHeroBrandMark({ size }: HeroBrandMarkOwnerProps) {
  return <span className={`${css.mark} ${css.heroMark}`} style={{ width: size, height: size }}><img className={css.heroImage} src={mark} alt="" /></span>
}

/** Render the Insight wordmark beside the separately slotted product mark. */
export function InsightBrandName() {
  return <span className={css.name}>因赛AI</span>
}
