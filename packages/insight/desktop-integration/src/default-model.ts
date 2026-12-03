/** Insight default model selection backed by the Gateway directory. */
import { Service, type Context, type Volatile } from '@deepseek-ai/cordis'
import type { Entry } from '@deepseek-ai/cordis-plugin-loader'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import type { InsightGatewayAdapter } from './host/model-gateway.ts'
import { INSIGHT_MODEL_PROVIDER } from './host/model-gateway.ts'

/** The saved default selection, or an empty object before the first choice. */
export interface SavedModelSelection {
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
}

const selectionSchema = z.object({ provider: z.string(), model: z.string(), reasoningEffort: z.string().optional() })

/** Read a saved preference only when all required routing fields are present. */
function parseSelection(value: unknown): ModelSelection | undefined {
  const parsed = selectionSchema.safeParse(value)
  if (!parsed.success) return undefined
  return { provider: parsed.data.provider, model: parsed.data.model,
    ...parsed.data.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(parsed.data.reasoningEffort) } }
}

/** Own the default and persist user changes in the Insight profile entry. */
class InsightDefaultModel extends Service {
  private saves: Promise<void> = Promise.resolve()
  private lastSaved: { snapshot: SavedModelSelection; selection: ModelSelection } | undefined

  constructor(ctx: Context, private readonly owner: Context, private readonly selection: Volatile<SavedModelSelection>,
    private readonly initial: ModelSelection, private readonly savedAtStartup: SavedModelSelection) {
    super(ctx, 'agentDefaultModel')
  }

  /** Read the current persisted selection, retaining the validated initial default before the first save. */
  currentSelection(): ModelSelection {
    const saved = this.selection.get()
    if (saved === this.lastSaved?.snapshot) return { ...this.lastSaved.selection }
    if (saved === this.savedAtStartup) return { ...this.initial }
    return parseSelection(saved) ?? { ...this.initial }
  }

  /** Persist selections in submission order without replacing other Insight configuration fields. */
  async saveSelection(next: ModelSelection): Promise<void> {
    const entry = this.owner.fiber.entry
    const editor = this.owner.get('configEditor') as {
      edit(entry: Entry, change: (current: Record<string, unknown>) => Record<string, unknown>): Promise<void>
    } | undefined
    if (entry === undefined || editor === undefined) return
    const selection = { provider: next.provider, model: next.model,
      ...next.reasoningEffort === undefined ? {} : { reasoningEffort: String(next.reasoningEffort) } }
    const saved = this.saves.then(async () => {
      await editor.edit(entry, current => ({ ...current, modelSelection: selection }))
      this.lastSaved = { snapshot: this.selection.get(), selection: {
        provider: selection.provider, model: selection.model,
        ...selection.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(selection.reasoningEffort) },
      } }
    })
    this.saves = saved.catch(() => {})
    await saved
  }
}

/**
 * Load the initial default before publishing the existing Agent default-model service.
 * @param ctx - Gateway-owned context.
 * @param owner - Insight profile entry that stores user selections.
 * @param adapter - Account-scoped Gateway adapter.
 * @param selection - Live Insight profile preference.
 * @returns when the directory and default service are available.
 */
export async function installInsightDefaultModel(ctx: Context, owner: Context, adapter: InsightGatewayAdapter,
  selection: Volatile<SavedModelSelection>): Promise<void> {
  await adapter.listModels(INSIGHT_MODEL_PROVIDER)
  const legacy: unknown = owner.fiber.entry?.parent.data.find(entry => entry.id === 'agent-default-model')?.config
  const saved = parseSelection(selection.get()) ?? parseSelection(legacy)
  const preferred = saved?.provider === INSIGHT_MODEL_PROVIDER ? saved.model : undefined
  const model = adapter.defaultModelId(preferred)
  const initial = { provider: INSIGHT_MODEL_PROVIDER, model,
    ...model === preferred && saved?.reasoningEffort !== undefined && adapter.supportsReasoningEffort(model, saved.reasoningEffort)
      ? { reasoningEffort: saved.reasoningEffort } : {} }
  new InsightDefaultModel(ctx, owner, selection, initial, selection.get())
}
