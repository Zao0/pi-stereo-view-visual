import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { executePi, setPiHostContext, type PiHostContext } from "./pi.ts";
import { buildBtwPrompt } from "./prompt.ts";
import { readSettings, ensureSettingsFile, writeModel, type BroSettings } from "./settings.ts";
import { captureShowTranscript } from "./show.ts";
import { BRO_FRAME_MS, BRO_SPINNER, BRO_TICK_MS } from "./spinner.ts";

/** How many recent main-session turns seed a side question, same as pi-bro's BTW context. */
export const BTW_CONTEXT_TURNS = 8;
/** The in-process Pi backend's own deadline (ms) for the side question. */
const BTW_DEADLINE_MS = 130_000;

export interface BtwTurn {
  question: string;
  answer: string;
}

export interface BroThreadState {
  turns: BtwTurn[];
  conversationId?: string;
}

export interface BtwThread {
  turns: BtwTurn[];
  /** The in-process session id that carries the side conversation across turns. */
  conversationId?: string;
}

/** The broker for btw: talks to the Pi SDK backend and exposes the thread to the Bro view. */
export class BroController {
  private thread: BtwThread = { turns: [] };
  private modelName = "";
  private running = false;
  private pending: string | undefined;
  private progress = "";
  private error: string | undefined;
  private startedAt: number | undefined;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private abortController: AbortController | undefined;
  /** Bumped by clear() and dispose() so a late result from an aborted turn cannot repopulate the thread. */
  private generation = 0;
  private readonly listeners = new Set<() => void>();

  onchange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  /** Whether something is running (used to reject a second question while busy). */
  isRunning(): boolean {
    return this.running;
  }

  /** The optimistic question shown in the view from submit until the turn settles. Never part of state(). */
  pendingQuestion(): string | undefined {
    return this.pending;
  }

  /** Milliseconds the current question has been running. */
  elapsedMs(): number {
    return this.startedAt === undefined ? 0 : Math.max(0, Date.now() - this.startedAt);
  }

  /** Whole seconds the current question has been running, for the view's clock. */
  elapsedSeconds(): number {
    return Math.floor(this.elapsedMs() / 1000);
  }

  /** Spinner glyph index derived from elapsed milliseconds; advances every BRO_FRAME_MS. */
  spinnerFrame(): number {
    return Math.floor(this.elapsedMs() / BRO_FRAME_MS) % BRO_SPINNER.length;
  }

  private startClock(): void {
    this.stopClock();
    this.startedAt = Date.now();
    const ticker = setInterval(() => { if (this.running) this.notify(); }, BRO_TICK_MS);
    (ticker as { unref?: () => void }).unref?.();
    this.ticker = ticker;
  }

  private stopClock(): void {
    if (this.ticker !== undefined) { clearInterval(this.ticker); this.ticker = undefined; }
    this.startedAt = undefined;
  }

  turns(): readonly BtwTurn[] {
    return this.thread.turns;
  }

  progressText(): string {
    return this.progress;
  }

  errorText(): string | undefined {
    return this.error;
  }

  /** Abort any running turn, drop the thread and its continuation, and notify the view. */
  clear(): void {
    this.generation += 1;
    this.abortController?.abort();
    this.abortController = undefined;
    this.thread = { turns: [] };
    this.error = undefined;
    this.progress = "";
    this.pending = undefined;
    this.running = false;
    this.stopClock();
    this.notify();
  }

  cancel(): void {
    this.abortController?.abort();
  }

  /** Drop timers and listeners when the Activity window closes; the thread is saved by the caller first. */
  dispose(): void {
    this.generation += 1;
    this.cancel();
    this.stopClock();
    this.running = false;
    this.pending = undefined;
    this.listeners.clear();
  }

  /** Everything needed to restore this side conversation after the Activity window is closed. */
  state(): BroThreadState {
    return {
      turns: this.thread.turns.map(turn => ({ ...turn })),
      ...(this.thread.conversationId ? { conversationId: this.thread.conversationId } : {}),
    };
  }

  /** Restore saved turns and continuation; unknown or legacy fields (full, views, summary) are ignored. */
  restore(state: BroThreadState): void {
    const turns = Array.isArray(state.turns)
      ? state.turns.filter(turn => turn && typeof turn.question === "string" && typeof turn.answer === "string")
        .map(turn => ({ question: turn.question, answer: turn.answer }))
      : [];
    this.thread = {
      turns,
      ...(typeof state.conversationId === "string" && state.conversationId ? { conversationId: state.conversationId } : {}),
    };
    this.error = undefined;
    this.progress = "";
    this.pending = undefined;
    this.notify();
  }

  private async loadSettings(): Promise<BroSettings> {
    const settings = await ensureSettingsFile();
    this.modelName = settings.model;
    return settings;
  }

  /** The model Bro is configured to use (<provider>/<id>), or "" when none was picked. */
  model(): string {
    return this.modelName;
  }

  /** Read the configured model from disk (for the Bro view header on session start). */
  async refreshModel(): Promise<void> {
    const settings = await readSettings();
    if (settings.model !== this.modelName) {
      this.modelName = settings.model;
      this.notify();
    }
  }

  /** Save a manually picked model (provider/id) for Bro; never inherited from the main window. */
  async setModel(model: string): Promise<void> {
    await writeModel(model);
    this.modelName = model.trim();
    this.error = undefined;
    this.notify();
  }

  private missingModelError(): string {
    return "No Bro model selected. Use /model in the Bro window to pick one.";
  }

  private hostContext(ctx: ExtensionContext): PiHostContext {
    let trusted = true;
    try { trusted = ctx.isProjectTrusted(); } catch { trusted = true; }
    return {
      modelRegistry: ctx.modelRegistry,
      scopedModels: ctx.scopedModels,
      model: ctx.model,
      isProjectTrusted: () => trusted,
    };
  }

  /** Ask a side question grounded in the last few main-session turns; the answer stays in this thread. */
  async ask(question: string, ctx: ExtensionContext): Promise<void> {
    const text = question.trim();
    if (!text || this.running) return;
    const generation = ++this.generation;
    this.running = true;
    this.error = undefined;
    this.pending = text;
    this.progress = "Thinking…";
    this.startClock();
    const controller = new AbortController();
    this.abortController = controller;
    // Shows the optimistic question and clock before any await (settings load, model call).
    this.notify();
    try {
      const settings = await this.loadSettings();
      if (generation !== this.generation) return;
      if (!settings.model) {
        this.error = this.missingModelError();
        this.progress = "";
        return;
      }
      setPiHostContext(this.hostContext(ctx));
      const source = captureShowTranscript(ctx, BTW_CONTEXT_TURNS);
      const history = this.thread.turns.length
        ? this.thread.turns.map((turn) => `> ${turn.question}\n\n${turn.answer}`).join("\n\n---\n\n")
        : undefined;
      const prompt = buildBtwPrompt(source?.text, text, history ? { history } : {});
      const outcome = await executePi(
        {
          feature: "btw",
          prompt,
          // Bro is always conversation-only/read-only: never workspace-full.
          access: "restricted",
          cwd: ctx.cwd,
          ...(this.thread.conversationId ? { continuation: { id: this.thread.conversationId } } : {}),
        },
        { model: settings.model, ...(settings.effort === "default" ? {} : { effort: settings.effort }) },
        controller.signal,
        (event) => {
          if (generation !== this.generation) return;
          if (event.kind === "text") {
            // Tokens arrive rapidly; store the latest text and let the running clock's ticker notify
            // once per frame instead of forcing a full layout + Markdown pass for every token.
            this.progress = event.text || "Thinking…";
          } else if (event.kind === "activity") {
            const next = `Running ${event.tool ?? event.label}…`;
            if (next !== this.progress) {
              this.progress = next;
              this.notify();
            }
          }
        },
        1_000,
        BTW_DEADLINE_MS,
        this.hostContext(ctx),
      );
      if (generation !== this.generation) return;
      if (outcome.status === "success") {
        this.thread.turns.push({ question: text, answer: outcome.text });
        if (outcome.continuation?.id) this.thread.conversationId = outcome.continuation.id;
        this.pending = undefined;
        this.progress = "";
      } else {
        if (outcome.continuationExpired) this.thread.conversationId = undefined;
        this.error = outcome.message;
        this.progress = "";
        // Keep the pending question beside the error; it is not persisted as a turn.
      }
    } catch (error) {
      if (generation !== this.generation) return;
      this.error = error instanceof Error ? error.message : String(error);
      this.progress = "";
    } finally {
      if (generation === this.generation) {
        if (this.abortController === controller) this.abortController = undefined;
        this.running = false;
        this.stopClock();
        this.notify();
      }
    }
  }
}
