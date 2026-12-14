/** Session model validation against the currently advertised provider catalog. */
import type { Context } from '@hackdevcode/cordis'
import { ReasoningEffortId } from '@hackdevcode/dsh-llm'
import { RemoteError } from '@hackdevcode/dsh-typert-protocol'
import type { ModelSelection } from './types.ts'

/**
 * Check a GUI selection against the current available provider catalog.
 * @param ctx - Host LLM registry.
 * @param selection - stored or explicitly requested selection.
 * @returns whether the exact model is currently advertised as available.
 */
export async function modelAvailable(ctx: Context, selection: ModelSelection): Promise<boolean> {
  try { return await ctx.llm.isModelInCatalog(selection.provider, selection.model) }
  catch (error) {
    throw new RemoteError('session/model-unavailable',
      error instanceof Error ? error.message : String(error),
      { provider: selection.provider, model: selection.model })
  }
}

/**
 * Make the default model one that works. When no default was ever chosen, or the default's provider is not
 * registered or offers no models without failing (a provider with no key), save the first available model.
 * DeepSeek is chosen only when no other provider offers a model.
 * @param ctx - Host LLM registry and default-model service.
 */
export async function ensureUsableDefault(ctx: Context): Promise<void> {
  const chosen = ctx.agentDefaultModel.currentSelection()
  const groups: Array<{ id: string; models: Awaited<ReturnType<typeof ctx.llm.listModels>> }> = []
  let chosenFailed = false
  for (const provider of ctx.llm.listProviders()) {
    try {
      const models = await ctx.llm.listModels(provider.id)
      if (models.length > 0) groups.push({ id: provider.id, models })
    } catch (_listError: unknown) {
      // One unreachable provider never blocks choosing another working provider; preserve the default if it was chosen.
      if (provider.id === chosen.provider) chosenFailed = true
    }
  }
  const usable = groups.some(group => group.id === chosen.provider && group.models.some(model => model.id === chosen.model))
  const first = groups.find(group => !group.id.startsWith('deepseek')) ?? groups[0]
  const model = first?.models[0]
  if (usable || (chosenFailed && chosen.provider !== '') || first === undefined || model === undefined) return
  const resolved = await ctx.llm.resolveModelInfo(first.id, model.id)
  const effort = resolved.reasoning?.defaultEffort
  await ctx.agentDefaultModel.saveSelection({
    provider: first.id,
    model: model.id,
    ...effort === undefined ? {} : { reasoningEffort: ReasoningEffortId(effort) },
  })
}
