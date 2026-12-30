/** Settings control for the account's analytics preference. */
import { useCallback, useId } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PreferenceState } from './preference.ts'
import css from './PreferenceRow.module.css'

/** Preference state and actions supplied to the settings slot. */
export interface PreferenceInjected {
  hooks: { preference: ObservableSnapshot<PreferenceState> }
  setEnabled(enabled: boolean): Promise<void>
  refresh(): Promise<void>
}

type Face = InjectFace<PreferenceInjected> & PropsLocale<'insight.analyticsPreference'>

/** Render the current preference and its available actions.
 * @param props - injected preference and locale.
 * @returns settings row.
 */
export function PreferenceRow({ usePreference, setEnabled, refresh, t }: PropsRuntime<'settings.general.group.data.item'> & Face) {
  const state = usePreference(value => value)
  const descriptionId = useId()
  const onChange = useCallback((enabled: boolean) => { void setEnabled(enabled) }, [setEnabled])
  const retry = useCallback(() => { void refresh() }, [refresh])
  return <div className={css.row}>
    <div className={css.text}>
      <div className={css.title}>{t('title')}</div>
      <div id={descriptionId} className={css.description}>{t('description')}</div>
      {state.status === 'error' && <div className={css.error} role="alert">{t(state.saveFailed ? 'saveFailed' : 'loadFailed')}
        {' '}<Button variant="ghost" size="sm" onClick={retry}>{t('retry')}</Button>
      </div>}
    </div>
    <Switch checked={state.enabled} label={t('title')} describedBy={descriptionId}
      disabled={state.status !== 'ready' || state.busy} onChange={onChange} />
  </div>
}
