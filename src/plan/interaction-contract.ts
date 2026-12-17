import { modeContractFromMessage } from "./mode-contract.ts";

export type PlanInteractionMode = "questions" | "discussion";

export const INTERACTION_CONTRACT_MESSAGE_TYPE = "plan-mode-interaction";
const INTERACTION_CONTRACT_VERSION = 1;

const CONTRACTS: Record<PlanInteractionMode, string> = {
  questions: `[PI PLAN MODE INTERACTION CONTRACT v1: QUESTIONS]
Plan Mode remains active with all read-only restrictions unchanged. Do not edit files, perform mutating actions, or implement the plan.
Structured questionnaires are unavailable in this integration. Ask clarifying questions as plain text in your assistant message and wait for the user's reply. End a decision-complete turn with plan_mode_complete alone.
Do not replay stale questions. Only the user can change this interaction mode.`,
  discussion: `[PI PLAN MODE INTERACTION CONTRACT v1: DISCUSSION]
Plan Mode remains active with all read-only restrictions unchanged. Do not edit files, perform mutating actions, or implement the plan.
This contract overrides the original Plan-mode rule that each advancing or finalizing turn must end with plan_mode_question or plan_mode_complete. You may analyze, answer, ask natural plain-text questions, and end with ordinary text without calling either tool.
Do not call plan_mode_question; structured questionnaires are unavailable. Ask all clarifying questions in plain text.
When the plan is decision-complete, you may call plan_mode_complete alone as the final action to display and save the complete plan. The host shows the plan in its Visual view; the user can run /plan. Continue revisions through the existing complete-replacement plan flow, and use plain-text questions when decisions remain.`,
};

export function createInteractionContractMessage(mode: PlanInteractionMode, timestamp = Date.now()) {
  return {
    role: "custom" as const,
    customType: INTERACTION_CONTRACT_MESSAGE_TYPE,
    content: CONTRACTS[mode],
    display: false,
    details: { version: INTERACTION_CONTRACT_VERSION, mode },
    timestamp,
  };
}

export function interactionContractFromMessage(message: unknown): PlanInteractionMode | undefined {
  const candidate = customMessage(message);
  if (candidate?.customType !== INTERACTION_CONTRACT_MESSAGE_TYPE || candidate.display !== false) return undefined;
  const details = candidate.details;
  if (!isRecord(details) || details.version !== INTERACTION_CONTRACT_VERSION) return undefined;
  const mode = details.mode;
  if (mode !== "questions" && mode !== "discussion") return undefined;
  return candidate.content === CONTRACTS[mode] ? mode : undefined;
}

export function latestInteractionContract(
  messages: readonly unknown[],
): { index: number; mode: PlanInteractionMode } | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const mode = interactionContractFromMessage(message);
    if (mode) return { index, mode };
    // Both transitions start a new boundary. Never inherit another workflow's interaction.
    if (modeContractFromMessage(customMessage(message))) return undefined;
  }
  return undefined;
}

// The caller owns enabled-state checks and durable publication of this fallback.
export function reconcileInteractionContract(messages: unknown[], expected: PlanInteractionMode): unknown[] {
  if (latestInteractionContract(messages)?.mode === expected) return messages;
  return [...messages, createInteractionContractMessage(expected, 0)];
}

// Match Pi's context-producing custom messages, not state entries or user/tool text.
function customMessage(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === "custom_message") return value;
  if (value.type === "message") {
    return isRecord(value.message) && value.message.role === "custom" ? value.message : undefined;
  }
  return value.type === undefined && value.role === "custom" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
