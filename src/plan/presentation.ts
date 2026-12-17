import type { PlanModeState } from "./state.ts";

/**
 * Pure status text for the host. No statusline widget, no editor widget,
 * no terminal input handling — the host owns all presentation surfaces.
 */
export function planModeStatusText(state: PlanModeState, toolSummary: () => string, managedDraft = false) {
  if (state.enabled) {
    const ready = state.latestPlan ? " A proposed plan is ready." : "";
    const interaction =
      state.interactionMode === "discussion"
        ? "Plain-text questions are used; structured questionnaires are unavailable."
        : "Explore, ask clarifying questions in plain text, and finish with plan_mode_complete when decision-ready.";
    const edits =
      managedDraft && !state.latestPlan
        ? "Only the managed Markdown draft can be edited."
        : "File edits remain blocked.";
    return `Plan mode is active.${ready} ${interaction} ${edits} ${toolSummary()}`;
  }
  if (state.savedPlan) return "A plan is saved for later.";
  if (state.activeImplementation) return "An implementation plan is active.";
  return "Plan mode is off.";
}
