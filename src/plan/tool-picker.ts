import { matchesKey, truncateToWidth, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";

/** One tool shown in the Plan tool picker. */
export interface PlanToolChoice {
  name: string;
  /** The tool's policy label, e.g. "built-in read-only", or a short description for blocked rows. */
  label: string;
  description: string;
  selected: boolean;
  /** Non-toggleable rows (policy-blocked, inactive or hidden tools) are shown as `✗` under "Blocked in Plan". */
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

interface RenderedRow {
  text: string;
  /** Row position in the flat, selectable-first list; undefined for section header lines. */
  rowIndex?: number;
}

/**
 * A small multi-select list of Plan-mode tools. `✓` marks an allowed, selected tool, `○` an allowed tool
 * that can be toggled with Space, and `✗` a tool that Plan mode blocks. Up/Down (or j/k) move, Space toggles,
 * Enter accepts, `r` restores the recommended defaults, Esc cancels. Disabled rows never toggle. Mouse clicks
 * toggle too. Kept deliberately simple: no search, no sub-screens, no external menu kit.
 */
export class PlanToolPicker implements Component {
  private readonly rows: PlanToolChoice[];
  private readonly selectableNames: Set<string>;
  private readonly defaultNames: string[];
  private readonly blockedStart: number;
  private index = 0;
  private selected: Set<string>;
  /** Row-area lines produced by the most recent render, used to map mouse y to a row. */
  private renderedRows: RenderedRow[] = [];
  /** Number of header lines above the row area in the most recent render. */
  private rowAreaOffset = 0;

  constructor(
    tools: readonly PlanToolChoice[],
    private readonly theme: PlanToolPickerTheme,
    private readonly done: (result: PlanToolPickerResult) => void,
    private readonly visible = 10,
    defaultNames: readonly string[] = [],
  ) {
    this.rows = tools.map(tool => ({ ...tool }));
    this.selectableNames = new Set(this.rows.filter(row => !row.disabled).map(row => row.name));
    this.defaultNames = defaultNames.filter(name => this.selectableNames.has(name));
    this.blockedStart = this.rows.findIndex(row => row.disabled);
    this.selected = new Set(
      this.rows.filter(row => row.selected && !row.disabled).map(row => row.name),
    );
  }

  private move(delta: number): void {
    if (!this.rows.length) return;
    this.index = (this.index + delta + this.rows.length) % this.rows.length;
  }

  private toggle(row: PlanToolChoice): void {
    if (row.disabled) return;
    if (this.selected.has(row.name)) this.selected.delete(row.name);
    else this.selected.add(row.name);
  }

  private restoreDefaults(): void {
    this.selected = new Set(this.defaultNames);
  }

  private accept(): void {
    this.done(this.rows.filter(row => this.selected.has(row.name)).map(row => row.name));
  }

  private renderRows(width: number): RenderedRow[] {
    const t = this.theme;
    const output: RenderedRow[] = [];
    const hasBlocked = this.blockedStart >= 0;
    const maxStart = Math.max(0, this.rows.length - this.visible);
    const start = Math.max(0, Math.min(this.index - Math.floor(this.visible / 2), maxStart));
    const end = Math.min(start + this.visible, this.rows.length);

    for (let position = start; position < end; position++) {
      const row = this.rows[position];
      if (position === start && this.blockedStart > 0 && start === 0) {
        output.push({ text: t.selected(" Allowed in Plan") });
      }
      if (hasBlocked && position === this.blockedStart) {
        if (output.length > 0) output.push({ text: "" });
        output.push({ text: t.error(" Blocked in Plan") });
      }
      const current = position === this.index;
      const pointer = current ? "→ " : "  ";
      let line: string;
      if (row.disabled) {
        const reason = row.disabledReason ?? "Not allowed in Plan mode";
        const label = row.label ?? row.description ?? "No description available";
        const description = label.startsWith(row.name) ? label : `${row.name} — ${label}`;
        line = truncateToWidth(
          `${pointer}${t.error("✗")} ${t.muted(`${description}  (${reason})`)}`,
          width,
          "…",
        );
      } else if (this.selected.has(row.name)) {
        line = truncateToWidth(`${pointer}${t.selected(`✓ ${row.name} — ${row.label}`)}`, width, "…");
      } else {
        const text = `${pointer}${t.muted("○")} ${row.name} — ${row.label}`;
        line = truncateToWidth(current ? t.selected(text) : text, width, "…");
      }
      output.push({ text: line, rowIndex: position });
    }
    if (start > 0 || end < this.rows.length) {
      output.push({ text: t.muted(`  (${this.index + 1}/${this.rows.length})`) });
    }
    return output;
  }

  render(width: number): string[] {
    const t = this.theme;
    const lines: string[] = [
      truncateToWidth(t.title(" Choose Plan mode tools"), width, "…"),
      truncateToWidth(t.muted(" ✓ allowed   ○ optional   ✗ blocked"), width, "…"),
      truncateToWidth(t.hint(" ↑↓/j/k move · Space toggle · Enter save/apply"), width, "…"),
      truncateToWidth(t.hint(" r restore defaults · Esc cancel"), width, "…"),
      "",
    ];
    if (!this.rows.length) {
      this.renderedRows = [];
      this.rowAreaOffset = lines.length;
      lines.push(t.muted(" No tools available."), "");
      return lines;
    }

    const rendered = this.renderRows(width);
    this.renderedRows = rendered;
    this.rowAreaOffset = lines.length;
    lines.push(...rendered.map(row => row.text));

    const active = this.rows[this.index];
    if (active) {
      lines.push("");
      lines.push(t.muted(truncateToWidth(`  ${active.description}`, width, "…")));
    }

    const blockedCount = this.blockedStart < 0 ? 0 : this.rows.length - this.blockedStart;
    lines.push("");
    lines.push(t.hint(truncateToWidth(`  ${this.selected.size} allowed · ${blockedCount} blocked`, width, "…")));
    if (this.defaultNames.length > 0) {
      lines.push(t.muted(truncateToWidth(`  Default: ${this.defaultNames.join(" ")}`, width, "…")));
    }
    return lines;
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, "up")) { this.move(-1); return; }
    if (matchesKey(data, "down")) { this.move(1); return; }
    if (matchesKey(data, "space")) { const row = this.rows[this.index]; if (row) this.toggle(row); return; }
    if (matchesKey(data, "r")) { this.restoreDefaults(); return; }
    if (matchesKey(data, "enter")) { this.accept(); return; }
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) { this.done(undefined); return; }
    if (matchesKey(data, "j")) { this.move(1); return; }
    if (matchesKey(data, "k")) { this.move(-1); return; }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" && event.type !== "press") return undefined;
    const item = this.renderedRows[event.y - this.rowAreaOffset];
    if (!item || item.rowIndex === undefined) return undefined;
    this.index = item.rowIndex;
    if (event.type === "click") this.toggle(this.rows[item.rowIndex]);
    return { handled: true, render: true };
  }
}
