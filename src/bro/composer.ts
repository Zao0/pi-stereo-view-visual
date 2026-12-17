import {
  matchesKey,
  type Component,
  type Focusable,
  type Input,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";

/** One Bro composer slash command offered in the inline suggestion list. */
export interface BroSlashCommand {
  readonly command: string;
  readonly description: string;
  /** True when the command accepts arguments after a space; Tab completes with a trailing space. */
  readonly acceptsArgs?: boolean;
}

/** The Bro composer's slash commands, in the order shown when the composer holds just `/`. */
export const BRO_SLASH_COMMANDS: readonly BroSlashCommand[] = [
  { command: "/model", description: "Pick Bro's model, or set it directly: /model <provider/id>", acceptsArgs: true },
  { command: "/clear", description: "Clear the Bro conversation" },
  { command: "/close", description: "Close the Bro window and save the thread" },
];

/** Commands matching the composer value. Suggestions only appear for a bare `/command` prefix with no arguments. */
export function filterBroSlashCommands(value: string): readonly BroSlashCommand[] {
  if (!value.startsWith("/") || /\s/.test(value)) return [];
  return BRO_SLASH_COMMANDS.filter(entry => entry.command.startsWith(value));
}

export interface BroComposerTheme {
  selected(text: string): string;
  description(text: string): string;
  hint(text: string): string;
}

/**
 * The Bro composer: a focusable wrapper around pi-tui's Input that offers inline slash-command suggestions above
 * the text row. Typing `/` lists the commands, further typing filters by prefix, Up/Down moves the selection,
 * Tab completes (arguments commands get a trailing space), Enter runs the selected command and Esc dismisses the
 * list first (the next Esc reaches Input's Escape handler and closes Bro). Commands with arguments keep working:
 * once the value contains a space or the user edits after a dismissal/completion, suggestions stay out of the way.
 * It also owns focus for the real Input, so clicking the composer focuses this wrapper and keys reach the Input.
 */
export class BroSlashComposer implements Component, Focusable {
  private index = 0;
  /** The value for which suggestions were dismissed (Esc) or completed (Tab), so they stay hidden until it changes. */
  private suppressedValue: string | undefined;
  private matches: readonly BroSlashCommand[] = [];

  constructor(
    private readonly input: Input,
    private readonly theme: () => BroComposerTheme,
    /** Draw one card row: the callback takes the row content and the inner width (total width minus the card borders). */
    private readonly cardRow: (content: string, inner: number) => string,
  ) {
    this.sync();
  }

  get focused(): boolean {
    return this.input.focused;
  }

  set focused(value: boolean) {
    this.input.focused = value;
  }

  /** The suggestions currently offered for the composer value (empty when hidden). */
  suggestions(): readonly BroSlashCommand[] {
    return this.sync();
  }

  /** Position of the highlighted suggestion, clamped to the current list. */
  selectedIndex(): number {
    this.sync();
    return this.index;
  }

  private sync(): readonly BroSlashCommand[] {
    const value = this.input.getValue();
    const next = value === this.suppressedValue ? [] : filterBroSlashCommands(value);
    const same = next.length === this.matches.length && next.every((entry, position) => entry === this.matches[position]);
    if (!same) {
      this.matches = next;
      this.index = 0;
    }
    if (this.index >= next.length) this.index = Math.max(0, next.length - 1);
    return this.matches;
  }

  private move(delta: number): void {
    const matches = this.sync();
    if (!matches.length) return;
    this.index = (this.index + delta + matches.length) % matches.length;
  }

  private choose(submit: boolean): void {
    const matches = this.sync();
    const chosen = matches[this.index];
    if (!chosen) return;
    const value = submit ? chosen.command : chosen.acceptsArgs ? `${chosen.command} ` : chosen.command;
    this.suppressedValue = value;
    this.input.setValue(value);
    this.matches = [];
    this.index = 0;
    if (submit) this.input.onSubmit?.(chosen.command);
  }

  handleInput(data: string): void {
    const matches = this.sync();
    if (matches.length > 0) {
      if (matchesKey(data, "up")) { this.move(-1); return; }
      if (matchesKey(data, "down")) { this.move(1); return; }
      if (matchesKey(data, "tab")) { this.choose(false); return; }
      if (matchesKey(data, "enter") || data === "\n") { this.choose(true); return; }
      if (matchesKey(data, "escape")) {
        // Dismiss the list without closing Bro; the next Esc reaches Input and closes the window.
        this.suppressedValue = this.input.getValue();
        this.matches = [];
        this.index = 0;
        return;
      }
    }
    const previous = this.input.getValue();
    this.input.handleInput(data);
    if (this.input.getValue() !== previous) this.suppressedValue = undefined;
    this.sync();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return this.input.handleMouse(event);
  }

  invalidate(): void {
    this.input.invalidate();
  }

  render(width: number): string[] {
    const inner = Math.max(1, width - 4);
    const lines: string[] = [];
    const matches = this.sync();
    if (matches.length > 0) {
      const theme = this.theme();
      const commandWidth = Math.max(...matches.map(entry => entry.command.length));
      matches.forEach((entry, position) => {
        const pointer = position === this.index ? "→ " : "  ";
        const command = entry.command.padEnd(commandWidth);
        const description = entry.description;
        const content = position === this.index
          ? theme.selected(`${pointer}${command}  ${description}`)
          : `${pointer}${command}  ${theme.description(description)}`;
        lines.push(this.cardRow(content, inner));
      });
    }
    lines.push(this.cardRow(this.input.render(inner)[0] ?? "", inner));
    return lines;
  }
}
