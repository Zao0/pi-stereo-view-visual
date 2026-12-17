import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  type ContextBoundary,
  createContextBoundary,
  type LocateContextBoundary,
  locateRawBoundary,
  parseContextBoundary,
} from "./context-boundary.ts";
import {
  createInteractionContractMessage,
  interactionContractFromMessage,
  latestInteractionContract,
  type PlanInteractionMode,
} from "./interaction-contract.ts";
import type { PlanInteractionRestoration, PlanModeState } from "./state.ts";

interface InteractionDependencies {
  getState(): PlanModeState;
  setState(state: PlanModeState): void;
  persistState(): void;
  captureCurrent(ctx: ExtensionContext): () => boolean;
  clearReadyIntent(): void;
  resetFinalization(): void;
  updateUi(ctx: ExtensionContext): void;
}

type Contract = ReturnType<typeof createInteractionContractMessage>;

/**
 * Minimal pure interaction controller. Structured questionnaires, terminal input
 * guards and shortcuts have been removed; the effective interaction mode is
 * always "discussion", but the persisted field remains for backward compatibility.
 */
export function createInteractionCoordinator(pi: ExtensionAPI, dependencies: InteractionDependencies) {
  function mode(): PlanInteractionMode {
    return "discussion";
  }

  function publish(_nextMode: PlanInteractionMode) {
    const { role: _role, timestamp: _timestamp, ...message } = createInteractionContractMessage("discussion");
    pi.sendMessage(message, { triggerTurn: false });
  }

  function reset() {
    // No in-flight questionnaires exist, so there is nothing to cancel.
  }

  function failClosed(ctx: ExtensionContext) {
    dependencies.resetFinalization();
    dependencies.clearReadyIntent();
    ctx.abort();
  }

  return {
    mode,
    publish,
    reset,
    questionsPaused: () => true,
    registeredShortcut: () => undefined,
    shortcutKey: (_ctx: ExtensionContext) => undefined,
    promptChanged(_open: boolean, ctx: ExtensionContext) {
      if (!dependencies.captureCurrent(ctx)()) return;
      dependencies.updateUi(ctx);
    },
    startSession(_ctx: ExtensionContext, _shortcut?: string, _otherShortcut?: string) {
      // No terminal input handlers are registered.
    },
    disposeSession() {
      reset();
    },
    toolExecutionEnd(_toolCallId: string, _ctx: ExtensionContext) {
      // Questionnaire abort handling removed.
    },
    transformContext(
      messages: unknown[],
      ctx: ExtensionContext,
      locate: LocateContextBoundary = locateRawBoundary,
      fullTranscript = false,
    ): unknown[] {
      const anchored = restoreInteractionHistory(
        messages,
        dependencies.getState().interactionRestorations ?? [],
        locate,
      );
      if (!dependencies.getState().enabled) return anchored;
      const expected = mode();
      if (latestInteractionContract(anchored)?.mode === expected) return anchored;
      const boundary = createContextBoundary(anchored, fullTranscript);
      const canonical = createInteractionContractMessage(expected, 0);
      const message = { ...canonical, details: { ...canonical.details, contextBoundary: boundary } };
      const previousState = dependencies.getState();
      try {
        dependencies.setState({
          ...previousState,
          interactionRestorations: [
            ...(previousState.interactionRestorations ?? []),
            { version: 1, mode: expected, boundary },
          ],
        });
        dependencies.persistState();
        const { role: _role, timestamp: _timestamp, ...persisted } = message;
        pi.sendMessage(persisted, { triggerTurn: false });
      } catch {
        dependencies.setState(previousState);
        failClosed(ctx);
      }
      return [...anchored, message];
    },
  };
}

function insertAtBoundary(messages: unknown[], message: Contract, index: number) {
  return [...messages.slice(0, index), message, ...messages.slice(index)];
}

function restorationFromMessage(value: unknown): PlanInteractionRestoration | undefined {
  const mode = interactionContractFromMessage(value);
  if (!mode) return undefined;
  const message = value as Contract & { details: { contextBoundary?: ContextBoundary } };
  const boundary = parseContextBoundary(message.details?.contextBoundary);
  return boundary ? { version: 1, mode, boundary } : undefined;
}

function restorationKey(value: PlanInteractionRestoration): string {
  return `${value.mode}:${value.boundary.view ?? "legacy"}:${value.boundary.length}:${value.boundary.hash}`;
}

function restoreInteractionHistory(
  messages: unknown[],
  history: readonly PlanInteractionRestoration[],
  locate: LocateContextBoundary,
): unknown[] {
  const restorations = new Map(history.map((value) => [restorationKey(value), value]));
  for (const message of messages) {
    const restored = restorationFromMessage(message);
    if (restored) restorations.set(restorationKey(restored), restored);
  }
  let result = messages;
  for (const [key, restored] of restorations) {
    const remaining = result.filter((message) => {
      const candidate = restorationFromMessage(message);
      return !candidate || restorationKey(candidate) !== key;
    });
    const index = locate(remaining, restored.boundary);
    if (index === undefined) continue;
    const canonical = createInteractionContractMessage(restored.mode, 0);
    const message = { ...canonical, details: { ...canonical.details, contextBoundary: restored.boundary } };
    result = insertAtBoundary(remaining, message, index);
  }
  return result;
}
