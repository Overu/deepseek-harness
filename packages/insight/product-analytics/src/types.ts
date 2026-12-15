/** Approved Insight product analytics events. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { ProductEventMap } from '@deepseek-ai/dsh-client-product-analytics/types'

export type {
  InsightMetricInput, InsightMetricName, InsightTelemetryAttributes, InsightTelemetryAccountContext,
  InsightTelemetryAccountProfile, InsightTelemetryAccountSource,
} from './telemetry-types.ts'
export type { InsightQueryPage, InsightSessionSummary, InsightSessionPage, InsightErrorObservation } from './query-types.ts'

/** Unique identifier created when an analytics event occurs. */
export type InsightAnalyticsEventId = Branded<'InsightAnalyticsEventId'>

/** A displayed Insight surface; visibility does not imply successful content loading. */
export interface InsightPageView {
  readonly page_name: 'skill_picker' | 'skill_center' | 'skill_detail' | 'canvas'
  readonly surface: 'menu' | 'main_panel' | 'dialog' | 'right_tab'
  readonly entry?: 'unknown' | 'composer' | 'skill_center'
  readonly target_id?: string
  readonly source?: 'official' | 'account' | 'shared'
  readonly option_count?: number
}

/** Event names and fields accepted by the Insight analytics service. */
export interface InsightEventMap {
  page_view: InsightPageView
  desktop_app_launch: { dsh_version?: string }
  desktop_upgrade_click: Record<never, never>
  desktop_upgrade_install_restart_click: Record<never, never>
  branch_session_click: ProductEventMap['branch_session_click']
  sidebar_menu_click: Pick<ProductEventMap['sidebar_menu_click'], 'menu_name'>
  more_menu_item_click: ProductEventMap['more_menu_item_click']
  send_button_click: ProductEventMap['send_button_click']
  model_switch: ProductEventMap['model_switch']
  thinking_level_switch: ProductEventMap['thinking_level_switch']
  agent_preset_switch: ProductEventMap['agent_preset_switch']
  plugin_add_button_click: Record<never, never>
  plugin_install_click: ProductEventMap['plugin_install_click']
  install_plugin_result: ProductEventMap['install_plugin_result']
  plugin_toggle: ProductEventMap['plugin_toggle']
  confirm_uninstall_plugin: ProductEventMap['confirm_uninstall_plugin']
}

/** Event submitted to the Host over the authenticated Remote. */
export type InsightAnalyticsEvent = {
  [K in keyof InsightEventMap]: {
    eventName: K
    attributes: InsightEventMap[K] & { user_id?: string }
    timestamp: number
    id: InsightAnalyticsEventId
  }
}[keyof InsightEventMap]
