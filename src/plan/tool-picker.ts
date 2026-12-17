import { matchesKey, truncateToWidth, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";

/** One tool shown in the Plan tool picker. */
export interface PlanToolChoice {
  name: string;
  /** The tool's policy label, e.g. "built-in read-only", or the reason it cannot be selected. */
  label: string;
  description: string;
  selected: boolean;
  disabled: boolean;
  disabledReason?: string;
}

export interface PlanToolPickerTheme {
  title(text: string): string;
  hint(text: string): string;
  error(text: string): string;
  selected(text: string): string;
  muted(text: string): string;
}

/** What the picker returns: the chosen tool names, or undefined when cancelled. */
export type PlanToolPickerResult = string[] | undefined;

/**
 * A small multi-select list of Plan-mode tools. Up/Down move, Space toggles the current tool, Enter accepts
 * (the result is the chosen names), Esc cancels. Disabled tools cannot be toggled. Mouse clicks toggle too.
 * Kept deliberately simple: no search, no sub-screens, no external menu kit.
 */
export class PlanToolPicker implements Component {
  private readonly rows: PlanToolChoice[];
  private index = 0;
  private readonly selected: Set<string>;

  constructor(
    tools: readonly PlanToolChoice[],
    private readonly theme: PlanToolPickerTheme,
    private readonly done: (result: PlanToolPickerResult) => void,
    private readonly visible = 10,
  ) {
    this.rows = tools.map(tool => ({ ...tool }));
    this.selected = new Set(tools.filter(tool => tool.selected && !tool.disabled).map(tool => tool.name));
  }

  private toggle(row: PlanToolChoice): void {
    if (row.disabled) return;
    if (this.selected.has(row.name)) this.selected.delete(row.name);
    else this.selected.add(row.name);
  }

  private move(delta: number): void {
    if (!this.rows.length) return;
    this.index = (this.index + delta + this.rows.length) % this.rows.length;
  }

  private accept(): void {
    this.done(this.rows.filter(row => this.selected.has(row.name)).map(row => row.name));
  }

  render(width: number): string[] {
    const t = this.theme;
    const lines: string[] = [
      t.title(" Choose Plan mode tools"),
      t.muted(" Space toggle · Enter start/apply · Esc cancel"),
      "",
    ];
    if (!this.rows.length) {
      lines.push(t.muted(" No tools available."), "");
      return lines;
    }
    const start = Math.max(0, Math.min(this.index - Math.floor(this.visible / 2), this.rows.length - this.visible));
    const end = Math.min(start + this.visible, this.rows.length);
    for (let position = start; position < end; position++) {
      const row = this.rows[position];
      const current = position === this.index;
      const box = this.selected.has(row.name) ? "[x]" : "[ ]";
      const pointer = current ? "→ " : "  ";
      const label = row.disabled ? row.label : `${row.name} — ${row.label}`;
      const line = `${pointer}${box} ${label}`;
      const shown = truncateToWidth(line, width, "…");
      lines.push(row.disabled ? t.muted(shown) : current ? t.selected(shown) : shown);
    }
    if (start > 0 || end < this.rows.length) {
      lines.push(t.muted(`  (${this.index + 1}/${this.rows.length})`));
    }
    const active = this.rows[this.index];
    if (active) {
      lines.push("");
      lines.push(t.muted(truncateToWidth(`  ${active.disabled ? active.disabledReason ?? active.label : active.description}`, width, "…")));
    }
    lines.push("");
    lines.push(t.hint(`  ${this.selected.size} selected`));
    return lines;
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, "up")) { this.move(-1); return; }
    if (matchesKey(data, "down")) { this.move(1); return; }
    if (matchesKey(data, "space")) { const row = this.rows[this.index]; if (row) this.toggle(row); return; }
    if (matchesKey(data, "enter")) { this.accept(); return; }
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) { this.done(undefined); return; }
    if (matchesKey(data, "j")) { this.move(1); return; }
    if (matchesKey(data, "k")) { this.move(-1); return; }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" && event.type !== "press") return undefined;
    const start = Math.max(0, Math.min(this.index - Math.floor(this.visible / 2), this.rows.length - this.visible));
    const rowPosition = start + event.y - 3;
    if (rowPosition < 0 || rowPosition >= this.rows.length) return undefined;
    this.index = rowPosition;
    if (event.type === "click") this.toggle(this.rows[rowPosition]);
    return { handled: true, render: true };
  }
}
