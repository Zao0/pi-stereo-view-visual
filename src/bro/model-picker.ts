import { matchesKey, truncateToWidth, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";

export interface BroModelPickerTheme {
  title(text: string): string;
  hint(text: string): string;
  muted(text: string): string;
  selected(text: string): string;
}

export interface BroModelChoice {
  /** `<provider>/<id>` */
  value: string;
  /** Display label, usually the model name or id. */
  label: string;
  provider: string;
}

export type BroModelPickerResult = string | undefined;

/**
 * A small single-select model list: type to filter, Up/Down to move, Enter to pick, Esc to cancel.
 * Plain pi-tui, no external menu kit.
 */
export class BroModelPicker implements Component {
  private readonly rows: BroModelChoice[];
  private filtered: BroModelChoice[];
  private index = 0;
  private filter = "";
  private readonly current?: string;

  constructor(
    choices: readonly BroModelChoice[],
    current: string | undefined,
    private readonly theme: BroModelPickerTheme,
    private readonly done: (result: BroModelPickerResult) => void,
    private readonly visible = 12,
  ) {
    this.rows = [...choices];
    this.filtered = [...choices];
    this.current = current;
    const at = current === undefined ? -1 : this.filtered.findIndex(choice => choice.value === current);
    if (at >= 0) this.index = at;
  }

  private refilter(): void {
    const term = this.filter.trim().toLowerCase();
    this.filtered = term
      ? this.rows.filter(choice => (choice.value + " " + choice.label + " " + choice.provider).toLowerCase().includes(term))
      : [...this.rows];
    this.index = Math.max(0, Math.min(this.index, this.filtered.length - 1));
  }

  private move(delta: number): void {
    if (!this.filtered.length) return;
    this.index = (this.index + delta + this.filtered.length) % this.filtered.length;
  }

  private choose(): void {
    const row = this.filtered[this.index];
    if (row) this.done(row.value);
  }

  render(width: number): string[] {
    const t = this.theme;
    const lines: string[] = [
      t.title(" Bro model"),
      t.muted(" Type to filter · ↑↓ move · Enter select · Esc cancel"),
    ];
    if (this.filter) lines.push(t.hint(` Filter: ${this.filter}`));
    lines.push("");
    if (!this.filtered.length) {
      lines.push(t.muted(" No models match."));
      return lines;
    }
    const start = Math.max(0, Math.min(this.index - Math.floor(this.visible / 2), this.filtered.length - this.visible));
    const end = Math.min(start + this.visible, this.filtered.length);
    for (let position = start; position < end; position++) {
      const row = this.filtered[position];
      const pointer = position === this.index ? "→ " : "  ";
      const mark = row.value === this.current ? "● " : "○ ";
      const line = truncateToWidth(`${pointer}${mark}${row.value}${row.label && row.label !== row.value ? `  — ${row.label}` : ""}`, width, "…");
      lines.push(position === this.index ? t.selected(line) : line);
    }
    if (start > 0 || end < this.filtered.length) lines.push(t.muted(`  (${this.index + 1}/${this.filtered.length})`));
    lines.push("");
    lines.push(t.hint(`  ${this.rows.length} models · current: ${this.current ?? "none"}`));
    return lines;
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, "up")) { this.move(-1); return; }
    if (matchesKey(data, "down")) { this.move(1); return; }
    if (matchesKey(data, "enter")) { this.choose(); return; }
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) { this.done(undefined); return; }
    if (matchesKey(data, "backspace")) { this.filter = this.filter.slice(0, -1); this.refilter(); return; }
    if (data.length === 1 && data.charCodeAt(0) >= 32 && data.charCodeAt(0) < 127) {
      this.filter += data;
      this.refilter();
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" && event.type !== "press") return undefined;
    const start = Math.max(0, Math.min(this.index - Math.floor(this.visible / 2), this.filtered.length - this.visible));
    const offset = this.filter ? 4 : 3;
    const rowPosition = start + event.y - offset;
    if (rowPosition < 0 || rowPosition >= this.filtered.length) return undefined;
    this.index = rowPosition;
    if (event.type === "click") this.choose();
    return { handled: true, render: true };
  }
}
