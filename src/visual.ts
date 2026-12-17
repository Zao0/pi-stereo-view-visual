import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type Component, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { dispatchMouseEvent } from "./mouse-dispatch.ts";

/** What a tool result carries when its renderer drew an interactive visual; pi-openui's render_widget sets it. */
export function isVisual(source: Component): boolean {
  return (source as { result?: { details?: { kind?: unknown } } }).result?.details?.kind === "widget";
}

const drawn = (value: unknown): value is Component =>
  !!value && typeof (value as Component).render === "function" && typeof (value as Component).invalidate === "function";

/** A visual that is not a tool result, such as the plan drawn by plan mode. */
export interface ExtraVisual {
  /** The stable identity of this visual among the session's visuals. */
  source: Component;
  /** The component that draws it. */
  widget: Component;
  /** Row label in Activity (defaults to Plan). */
  label?: string;
  /** Which extra source owns this visual: plan visuals answer to planChanged. */
  kind?: "plan";
}

/** How Activity's document offers the visuals that the Visual view draws. */
export interface VisualHost {
  /** The visual the Visual view draws now. */
  shown(): Component | undefined;
  /** A visual's place among the session's visuals, from 1; 0 once it left the history. */
  number(source: Component): number;
  /** Draw a visual in the Visual view. */
  open(source: Component): void;
  /** Visually drawn extras that are not tool results, in display order. */
  extras(): readonly ExtraVisual[];
}

/**
 * The component a visual's tool drew for its result. Pi replaces it on theme changes and expansion toggles, so it is
 * read again on every use. pi-openui keeps a visual's state outside the component, by call id, so each instance draws it.
 */
export function visualWidget(source: Component): Component | undefined {
  const native = source as { resultRendererComponent?: unknown; selfRenderContainer?: { children?: unknown[] } };
  const rendered = native.resultRendererComponent;
  if (drawn(rendered)) return rendered;
  for (const region of native.selfRenderContainer?.children ?? []) {
    const child = (region as { child?: unknown }).child;
    if (drawn(child)) return child;
  }
  return undefined;
}

/** The note shown while there is no visual to draw, then a way back to the tool stream. */
const NO_VISUALS = [
  "",
  " No visuals yet.",
  " Ask the agent to draw one, for example with render_widget,",
  " or run /openui-gallery to see samples.",
  "",
];
const BACK = "[ Thinking ]";

/**
 * The Visual view of Activity: one visual drawn by the component its tool made, at the panel's width. Nothing else
 * draws that component in the same frame, so it keeps a single layout. A visual taller than the panel is scrolled by
 * the panel: mouse events reach the visual in its own rows first, and those it does not use go on to the panel.
 */
export class VisualDocument implements Component {
  private lines: readonly string[] = [];
  /** Columns and row of the way back in the note; none while a visual is drawn. */
  private back?: { start: number; end: number; row: number };

  constructor(private readonly visual: () => Component | undefined, private readonly theme: () => Theme,
    private readonly interact: () => void, private readonly leave: () => void) {}

  render(width: number): string[] {
    const theme = this.theme();
    const widget = this.visual();
    this.back = undefined;
    if (!widget) {
      // The way back follows the note, on the row after its last entry.
      this.back = { start: 1, end: 1 + BACK.length, row: NO_VISUALS.length };
      this.lines = [...NO_VISUALS, " " + theme.fg("accent", BACK)];
    } else {
      try {
        const lines = widget.render(width) ?? [];
        // Its renderer may reuse its row arrays, so keep a copy of the ones on screen.
        this.lines = lines.length ? [...lines] : [theme.fg("dim", "(this visual is empty)")];
      } catch (error) {
        // A visual that cannot be drawn is its own problem; the split stays on.
        const reason = error instanceof Error ? error.message : String(error);
        this.lines = ["", theme.fg("error", " The visual could not be drawn."), theme.fg("dim", " " + reason)];
      }
    }
    return this.lines.map(line => truncateToWidth(line, width, "…"));
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const widget = this.visual();
    if (!widget) return this.note(event);
    // A wheel or a left press makes the panel, here its Visual view, the active one, as in the stream.
    if (event.type === "wheel" || (event.type === "press" && event.button === "left")) this.interact();
    // A release only follows a press the visual took; Pi sends it there directly.
    if (event.type === "release" || event.y < 0 || event.y >= this.lines.length) return undefined;
    return dispatchMouseEvent(widget, { ...event, height: this.lines.length });
  }

  private note(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const back = this.back;
    if (!back || event.button !== "left" || event.y !== back.row) return undefined;
    if (event.type === "press") return event.x >= back.start && event.x < back.end ? { capture: true } : undefined;
    if (event.type !== "click" || event.x < back.start || event.x >= back.end) return undefined;
    this.leave();
    return { handled: true, render: true };
  }

  invalidate(): void { this.lines = []; }
}
