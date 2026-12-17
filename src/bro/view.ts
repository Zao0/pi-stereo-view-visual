import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { Markdown, truncateToWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import type { BroController } from "./controller.ts";
import { BRO_SPINNER } from "./spinner.ts";

/** What the card's title/status bar shows; the layout draws the border and scroll indicator around it. */
export interface BroStatus {
  model: string;
  mode: string;
  running: boolean;
  seconds: number;
  /** Spinner glyph index shared with the body's progress line. */
  frame: number;
}

/** Status texts are phase hints ("Thinking…", "Running read…"), not streamed answer text. */
const statusOnly = (text: string): boolean => !text.includes("\n") && /^(Thinking|Running|Working)\b/.test(text);

/** Cached Markdown output keyed by width + text; the theme identity invalidates it when the theme changes. */
interface MarkdownCacheEntry {
  key: string;
  theme: Theme;
  lines: readonly string[];
}

/**
 * The Bro view body in Activity: the side-conversation turns, the optimistic pending question, the streamed
 * partial answer, progress and the last error. It draws content rows only; the layout wraps them in the card's
 * border and keeps the title bar, composer and hints fixed outside the scroll view.
 */
export class BroDocument implements Component {
  private readonly answers = new Map<number, MarkdownCacheEntry>();
  private partial: MarkdownCacheEntry | undefined;
  private lastTheme: Theme | undefined;

  constructor(private readonly controller: BroController, private readonly theme: () => Theme) {}

  /** The fixed title bar's values, read on every render so the model, clock and spinner frame stay current. */
  status(): BroStatus {
    return {
      model: this.controller.model() || "no model — /model to pick",
      // Bro is always conversation-only/read-only; there is no permission mode.
      mode: "conversation-only",
      running: this.controller.isRunning(),
      seconds: this.controller.elapsedSeconds(),
      frame: this.controller.spinnerFrame(),
    };
  }

  /** Reset all rendered Markdown when the theme changes, even before the TUI invalidates this component. */
  private syncTheme(theme: Theme): void {
    if (this.lastTheme === theme) return;
    this.lastTheme = theme;
    this.answers.clear();
    this.partial = undefined;
  }

  /** Render (or reuse) Markdown lines for one turn or the streamed partial answer. */
  private markdown(slot: number | "partial", text: string, width: number, theme: Theme): readonly string[] {
    const key = `${width}\u0000${text}`;
    const entry = slot === "partial" ? this.partial : this.answers.get(slot);
    if (entry && entry.key === key && entry.theme === theme) return entry.lines;
    const lines = new Markdown(text, 0, 0, getMarkdownTheme()).render(width);
    const next: MarkdownCacheEntry = { key, theme, lines };
    if (slot === "partial") this.partial = next;
    else this.answers.set(slot, next);
    return lines;
  }

  private progressLine(theme: Theme, progress: string): string {
    const frame = BRO_SPINNER[this.controller.spinnerFrame() % BRO_SPINNER.length];
    return theme.fg("accent", theme.bold(`${frame} ${progress || "Working…"} · ${this.controller.elapsedSeconds()}s`));
  }

  render(width: number): string[] {
    const theme = this.theme();
    this.syncTheme(theme);
    const inner = Math.max(1, width);
    const lines: string[] = [];
    const turns = this.controller.turns();
    const pending = this.controller.pendingQuestion();
    const running = this.controller.isRunning();
    const error = this.controller.errorText();
    const progress = this.controller.progressText();
    const streaming = running && progress !== "" && !statusOnly(progress);

    // Drop cached answers for turns that no longer exist (for example after /clear) and any stale
    // partial answer once the turn settles, so a closed or cleared view keeps no rendered output.
    if (this.answers.size > turns.length) {
      for (const index of [...this.answers.keys()]) if (index >= turns.length) this.answers.delete(index);
    }
    if (!streaming) this.partial = undefined;

    if (!turns.length && pending === undefined && !running && !error) {
      lines.push(theme.fg("dim", "Ask a question in the composer · Enter send · Esc close"));
      lines.push("");
      lines.push(theme.fg("dim", "Bro answers in a private Pi session and never enters the main conversation."));
      lines.push(theme.fg("dim", "Type /model to pick Bro's own model, or /clear to start a fresh thread."));
      return lines;
    }

    for (const [index, turn] of turns.entries()) {
      if (index > 0) {
        lines.push(theme.fg("border", "─".repeat(inner)));
        lines.push("");
      }
      lines.push(theme.fg("muted", theme.bold("You")));
      lines.push(...wrapTextWithAnsi(turn.question, inner));
      lines.push("");
      lines.push(theme.fg("accent", theme.bold("Bro")));
      lines.push(...this.markdown(index, turn.answer, inner, theme));
    }

    if (pending !== undefined) {
      // The optimistic pending turn: question immediately, then Bro's progress, partial answer or error.
      if (turns.length > 0) {
        lines.push(theme.fg("border", "─".repeat(inner)));
        lines.push("");
      }
      lines.push(theme.fg("muted", theme.bold("You")));
      lines.push(...wrapTextWithAnsi(pending, inner));
      lines.push("");
      lines.push(theme.fg("accent", theme.bold("Bro")));
      if (running) {
        if (streaming) {
          lines.push(...this.markdown("partial", progress, inner, theme));
        } else {
          lines.push(this.progressLine(theme, progress));
        }
      }
    } else if (running) {
      // Defensive: a running turn normally has a pending question, but keep progress visible without one.
      if (turns.length) lines.push("");
      if (streaming) {
        lines.push(...this.markdown("partial", progress, inner, theme));
      } else {
        lines.push(this.progressLine(theme, progress));
      }
    }

    if (error) {
      lines.push("");
      const rows = wrapTextWithAnsi(error, Math.max(1, inner - 2));
      rows.forEach((row, index) => lines.push(theme.fg("error", (index === 0 ? "! " : "  ") + row)));
    }

    // Keep every row inside the card; the layout adds the side borders and padding.
    return lines.map(line => truncateToWidth(line, inner, "…"));
  }

  invalidate(): void {
    this.answers.clear();
    this.partial = undefined;
  }
}
