import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { findAvailableImplementationModel, snapshotAvailableImplementationModels } from "./implementation-models.ts";
import { configuredImplementationModel, configuredImplementationThinkingLevel, type PlanModeFixedThinkingLevel, type PlanModeSettings } from "./settings.ts";
import type { ImplementationRuntimeSelection } from "./state.ts";

export type FreshImplementationTiming = "immediate" | "after-settled";

/** Resolve fresh-implementation runtime defaults from settings. Menus were removed. */
export function createPlanActionController(options: {
  getThinkingLevel(): PlanModeFixedThinkingLevel | undefined;
  getSettings(): PlanModeSettings;
}) {
  return {
    defaults(): ImplementationRuntimeSelection {
      const settings = options.getSettings();
      const configuredModel = configuredImplementationModel(settings);
      const configuredThinking = configuredImplementationThinkingLevel(settings);
      return {
        ...(configuredModel ? { model: { ...configuredModel } } : {}),
        ...(configuredThinking ? { thinkingLevel: configuredThinking } : {}),
      };
    },
    effectiveDefaults(ctx: ExtensionContext): ImplementationRuntimeSelection {
      const defaults = this.defaults();
      const available = findAvailableImplementationModel(snapshotAvailableImplementationModels(ctx), defaults.model);
      const planModel = ctx.model ? { provider: ctx.model.provider, modelId: ctx.model.id } : undefined;
      const model = available ? { provider: available.provider, modelId: available.id } : planModel;
      const thinkingLevel = defaults.thinkingLevel ?? options.getThinkingLevel();
      return {
        ...(model ? { model } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
      };
    },
  };
}
