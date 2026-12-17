/**
 * The plan visual: takes the plan content pushed by the vendored plan mode and draws it inside this
 * extension's existing Visual view.
 *
 * This module owns two objects for the whole session:
 *  - a stable `source` identity, reused across every content change so Activity's `◈ Visual N` row,
 *    the browser index and the open state never churn when the plan text is revised;
 *  - a `widget` Component that renders the latest snapshot on every frame.
 *
 * With pi-openui present the plan Markdown is compiled to OpenUI Lang (`##` sections become Tabs);
 * without it the plan falls back to a plain pi-tui Markdown render. The pi-openui import is always
 * dynamic and optional, so this extension still loads in a repo where pi-openui is not installed.
 */

import { Markdown, type Component } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";

/** The shape pushed by plan mode's single content funnel (structurally matches src/plan's type). */
export interface PlanContentSnapshot {
  kind: "draft" | "ready" | "saved" | "active" | "none";
  text?: string;
  /** A status line when there is no plan text yet (draft waiting/unavailable). */
  status?: string;
  /** True when the user explicitly asked to show the plan again (/plan show). */
  focus?: boolean;
}

export interface PlanVisualSection {
  /** The `##` heading, trimmed. */
  title: string;
  /** The section body, without the heading line, trimmed. */
  body: string;
}

export interface PlanVisual {
  /** The plan's title, from the first `#` heading, or empty when the plan has none. */
  title: string;
  /** The plan's sections in order. */
  sections: PlanVisualSection[];
  /** OpenUI Lang source that draws the plan. */
  source: string;
}

/** OpenUI Lang source budget; pi-openui's Markdown text limit is 30,000 characters per block. */
export const PLAN_VISUAL_MAX_CHARS = 28_000;

const HEADING_1 = /^#\s+(.+?)\s*$/;
const HEADING_2 = /^##\s+(.+?)\s*$/;

/** Split a plan into its `#` title and `##` sections. Text before the first `##` is a section with an empty title. */
export function splitPlan(markdown: string): { title: string; sections: PlanVisualSection[] } {
  const lines = String(markdown ?? "").replace(/\r/g, "").split("\n");
  let title = "";
  const sections: PlanVisualSection[] = [];
  let current: { title: string; body: string[] } | undefined;
  const flush = () => {
    if (!current) return;
    const body = current.body.join("\n").trim();
    if (current.title || body) sections.push({ title: current.title, body });
    current = undefined;
  };
  for (const line of lines) {
    const h1 = HEADING_1.exec(line);
    if (h1 && !title) {
      title = h1[1].trim();
      continue;
    }
    const h2 = HEADING_2.exec(line);
    if (h2) {
      flush();
      current = { title: h2[1].trim(), body: [] };
      continue;
    }
    if (!current) current = { title: "", body: [] };
    current.body.push(line);
  }
  flush();
  return { title, sections };
}

/** Escape a string for OpenUI Lang: quoted, with backslashes and double quotes escaped. */
export function quote(value: string): string {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}

/** Cap a section body to the remaining budget. A cut body ends with a truncation marker. */
function capBody(body: string, remaining: number): string {
  if (body.length <= remaining) return body;
  const marker = "\n\n… (truncated)";
  const room = Math.max(0, remaining - marker.length);
  return body.slice(0, room).trimEnd() + marker;
}

/** The label a section's TabItem carries when the section has no `##` heading of its own. */
function sectionLabel(section: PlanVisualSection, index: number, total: number): string {
  if (section.title) return section.title;
  return total === 1 ? "Plan" : index === 0 ? "Overview" : `Section ${index + 1}`;
}

/**
 * Build the visual for a plan. One section becomes a title and a Markdown block; several become a title and Tabs.
 * A plan with no text at all returns no visual.
 */
export function planVisual(markdown: string): PlanVisual | undefined {
  const text = String(markdown ?? "").replace(/\r/g, "").trim();
  if (!text) return undefined;
  const { title, sections } = splitPlan(text);
  if (!sections.length) return undefined;

  let budget = PLAN_VISUAL_MAX_CHARS - (title ? title.length + 24 : 0);
  const bodies = sections.map(section => {
    const room = Math.max(0, budget - (section.title.length + 24));
    const body = capBody(section.body, room);
    budget -= body.length + section.title.length + 24;
    return body;
  });

  const lines: string[] = [];
  const push = (line: string) => lines.push(line);
  const titleBlock = title ? "titleBlock = Text(" + quote(title) + ', "title")' : undefined;

  if (sections.length === 1) {
    const body = bodies[0] || "(empty)";
    if (titleBlock) {
      push("root = Stack([plan])");
      push(titleBlock);
      push('plan = Stack([titleBlock, body], "column", "s")');
      push("body = Markdown(" + quote(body) + ")");
    } else {
      push("root = Stack([plan])");
      push("plan = Markdown(" + quote(body) + ")");
    }
    return { title, sections, source: lines.join("\n") };
  }

  push("root = Stack([plan])");
  if (titleBlock) push(titleBlock);
  const tabs: string[] = [];
  sections.forEach((section, index) => {
    const id = `body${index + 1}`;
    const tab = `tab${index + 1}`;
    push(`${id} = Markdown(${quote(bodies[index] || "(empty)")})`);
    push(`${tab} = TabItem(${quote(sectionLabel(section, index, sections.length))}, [${id}])`);
    tabs.push(tab);
  });
  push(`tabs = Tabs([${tabs.join(", ")}])`);
  push(titleBlock
    ? 'plan = Stack([titleBlock, tabs], "column", "s")'
    : "plan = tabs");
  return { title, sections, source: lines.join("\n") };
}

/** The short status label drawn above a plan, keyed by snapshot kind. Plain text, no terminal control sequences. */
export function planTitle(snapshot: PlanContentSnapshot): string {
  switch (snapshot.kind) {
    case "draft": return "Plan draft";
    case "ready": return "Plan · Ready";
    case "saved": return "Plan saved";
    case "active": return "Plan implementing";
    default: return "Plan";
  }
}

/** pi-openui's compiler and widget, loaded lazily so this extension still runs when pi-openui is absent. */
type OpenUI = {
  compile: (source: string) => { ok: boolean; root: unknown; errors: string[] };
  OpenUIWidget: new (id: string, root: unknown, theme: unknown, mode: "live") => Component;
};
let openuiPromise: Promise<OpenUI | undefined> | undefined;
function loadOpenUI(): Promise<OpenUI | undefined> {
  openuiPromise ??= Promise.all([
    import("pi-openui/src/lang/library.ts"),
    import("pi-openui/src/pi/widget.ts"),
  ]).then(([library, widget]) => ({
    compile: library.compile as OpenUI["compile"],
    OpenUIWidget: widget.OpenUIWidget as OpenUI["OpenUIWidget"],
  })).catch(() => undefined);
  return openuiPromise;
}

/**
 * Draws the current plan snapshot. The text and theme are read from the controller on every render,
 * so a revised plan or a theme change is picked up without rebuilding this component. The inner
 * compiled component is cached per {text, theme} and a fresh widget id is used per content revision.
 */
export class PlanWidget implements Component {
  private openui: OpenUI | undefined;
  private loaded = false;
  private cached: { text: string; theme: unknown; component: Component } | undefined;

  constructor(private readonly controller: PlanVisualController, private readonly theme: () => unknown) {
    void loadOpenUI().then(openui => {
      this.openui = openui;
      this.loaded = true;
      this.cached = undefined;
      this.controller.notify();
    });
  }

  /** pi-openui keeps widget state by id, so a revised plan gets its own id; otherwise it would redraw the old one. */
  private idFor(text: string): string {
    let hash = 0;
    for (let index = 0; index < text.length; index++) hash = (hash * 31 + text.charCodeAt(index)) | 0;
    return `plan-visual:${hash.toString(36)}:${text.length}`;
  }

  private inner(text: string): Component | undefined {
    const theme = this.theme();
    if (this.cached && this.cached.text === text && this.cached.theme === theme) return this.cached.component;
    let component: Component | undefined;
    if (this.loaded && this.openui) {
      const visual = planVisual(text);
      if (visual) {
        const compiled = this.openui.compile(visual.source);
        if (compiled.ok && compiled.root) {
          component = new this.openui.OpenUIWidget(this.idFor(text), compiled.root, theme, "live");
        }
      }
    }
    if (!component) {
      // Plain Markdown reads the plan's title and sections without pi-openui.
      component = new Markdown(text, 0, 0, getMarkdownTheme());
    }
    this.cached = { text, theme, component };
    return component;
  }

  render(width: number): string[] {
    const snapshot = this.controller.snapshot();
    const text = this.controller.text();
    const title = planTitle(snapshot);
    if (!text) {
      // A draft that has not written yet, or whose file cannot be read: show the reason instead of an empty visual.
      return typeof snapshot.status === "string" && snapshot.status ? [title, "", snapshot.status] : [];
    }
    const rows: string[] = [title];
    try {
      rows.push(...(this.inner(text)?.render(width) ?? []));
    } catch {
      // A failed compile/render must not take down the Visual view.
    }
    return rows;
  }

  invalidate(): void {
    this.cached?.component.invalidate?.();
  }

  handleMouse: Component["handleMouse"] = event => {
    const text = this.controller.text();
    return text ? this.inner(text)?.handleMouse?.(event) : undefined;
  };
}

/**
 * Owns the session's plan content. The same `source` and `widget` objects are exposed for the whole
 * session, so callers can key their visual list/rows on `source` without churn when text changes.
 */
export interface PlanChange {
  /** The snapshot's kind, text, or status differs from the previous one. */
  changed: boolean;
  /** The user explicitly asked to show the plan again (/plan show). */
  focus: boolean;
}

export class PlanVisualController {
  readonly source: Component = { render: () => [], invalidate: () => {} };
  readonly widget: PlanWidget;
  private snapshotValue: PlanContentSnapshot = { kind: "none" };
  private readonly listeners = new Set<(change: PlanChange) => void>();

  constructor(theme: () => unknown) {
    this.widget = new PlanWidget(this, theme);
  }

  accept(snapshot: PlanContentSnapshot): void {
    const next = snapshot ?? { kind: "none" as const };
    const prev = this.snapshotValue;
    this.snapshotValue = next;
    const changed = prev.kind !== next.kind || (prev.text ?? "") !== (next.text ?? "") || (prev.status ?? "") !== (next.status ?? "");
    this.notify({ changed, focus: snapshot?.focus === true });
  }

  snapshot(): PlanContentSnapshot {
    return this.snapshotValue;
  }

  /** The trimmed plan text, or undefined when there is no plan to draw. */
  text(): string | undefined {
    const text = this.snapshotValue.text;
    return typeof text === "string" && text.trim() ? text : undefined;
  }

  /** Whether a plan visual should be present in the Visual list and Activity stream. */
  hasContent(): boolean {
    if (this.snapshotValue.kind === "none") return false;
    return this.text() !== undefined || typeof this.snapshotValue.status === "string";
  }

  /** The non-tool visual pair for layout, or undefined when the plan is cleared/empty. */
  extra(): { source: Component; widget: Component; label: string; kind: "plan" } | undefined {
    return this.hasContent() ? { source: this.source, widget: this.widget, label: "Plan", kind: "plan" } : undefined;
  }

  /** Register a change callback; returns an unsubscribe function. */
  onChange(listener: (change: PlanChange) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Notify layout/host that plan content (or the lazy widget) changed. */
  notify(change: PlanChange = { changed: false, focus: false }): void {
    for (const listener of [...this.listeners]) listener(change);
  }
}
