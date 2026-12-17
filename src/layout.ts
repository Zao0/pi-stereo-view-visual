import { setImmediate } from "node:timers/promises";
import type { Theme, ToolInfo } from "@earendil-works/pi-coding-agent";
import {
  Container, HStack, Input, isViewportTUI, mixColors, MouseRegion, rgbColor, ScrollView, Text, truncateToWidth, visibleWidth, VStack, wrapTextWithAnsi,
  type Color, type Component, type RgbColor, type ScrollViewOptions, type StackChild, type TUI, type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { NativeDocument, type DocumentTurns, type Pane } from "./native.ts";
import { parseHex, turnColor, pointerMotionAvailable, type TurnMix } from "./turns.ts";
import { NativeContentIndex, type ContentEntry } from "./content.ts";
import { NestedCalls } from "./nested-calls.ts";
import type { TurnMarkSetting, Preferences } from "./preferences.ts";
import type { TranscriptTimestamps } from "./timestamps.ts";
import { PANEL_SEARCH_ROWS, PanelSearch, PanelSearchShortcut, type SearchHit } from "./search.ts";
import { SplitSurface } from "./surface.ts";
import { BroSlashComposer, type BroComposerTheme } from "./bro/composer.ts";
import { BRO_SPINNER } from "./bro/spinner.ts";
import { showsPiWindow } from "./pi-windows.ts";
import { VisualDocument, visualWidget, type ExtraVisual, type VisualHost } from "./visual.ts";
import { sameValues } from "./render-cache.ts";
import type { Problem } from "./report.ts";

/** The source identity of a visual entry: a tool call's component, or the plan visual's stable source. */
const sourceOf = (entry: ContentEntry | undefined): Component | undefined =>
  entry === undefined ? undefined : (entry.extra?.source ?? entry.source);

/** What the Bro card's fixed title bar draws. */
export interface BroStatusLine {
  model: string;
  mode: string;
  running: boolean;
  seconds: number;
  /** Spinner glyph index shared with the body's progress line. */
  frame: number;
}

/** An on-demand side view in Activity, such as Bro; it exists only while its window is open. */
export interface BroHost {
  /** The component drawn as the card's scrollable body. */
  document: Component;
  /** The model, mode label and running clock shown in the title bar. */
  status(): BroStatusLine;
  /** Submit a question typed in the Bro composer. */
  submit(text: string): void;
  /** Close the window, saving the conversation and releasing its components. */
  close(): void;
}

type NativeTui = TUI & {
  layoutRoot?: Container;
  setLayoutRoot(component: Component | undefined): void;
  getFocusedComponent(): Component | null;
};
const MIN_CHAT = 24;
const MIN_ACTIVITY = 40;
const MIN_ROWS = 4;
// The longest text labels plus the chevron and spaces between controls.
const TOOLBAR_TEXT_WIDTH = 41;
const TOOLBAR_ICON_WIDTH = 29;
const TOOLBAR_BUTTON_WIDTH = 6;

/**
 * A control that renders again only when one of its inputs changes. Every spinner frame lays out
 * all toolbar and panel controls; restyling unchanged labels would cost more than the panels themselves.
 */
function memoized(inputs: (width: number) => unknown[], render: (width: number) => readonly string[]): Component {
  let last: { inputs: unknown[]; lines: readonly string[] } | undefined;
  return {
    render: width => {
      const current = inputs(width);
      if (last && sameValues(last.inputs, current)) return last.lines;
      last = { inputs: current, lines: render(width) };
      return last.lines;
    },
    invalidate: () => { last = undefined; },
  };
}

class PanelScrollView extends ScrollView {
  constructor(component: Component, options: ScrollViewOptions, private readonly interact: () => void, active: () => boolean) {
    super(component, options);
    // Pi sends keyboard scrolling and native search to the primary ScrollView; follow the active panel.
    Object.defineProperty(this, "primary", { get: active });
  }

  override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
    if (event.type === "wheel" || (event.type === "press" && event.button === "left")) this.interact();
    // Native layout already dispatches to the visible document with its scroll offset.
    // Container routing here would send the event into unrelated off-screen rows.
    return undefined;
  }
}
class NativeSurfaceScrollView extends ScrollView {
  override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
    if (event.type !== "wheel" || !event.wheelDelta) return undefined;
    this.scrollBy(event.wheelDelta);
    return { handled: true, target: { component: this, originX: event.screenX - event.x,
      originY: event.screenY - event.y, width: event.width, height: event.height } };
  }
}

class ButtonStack extends VStack {
  private style: "icons" | "text" = "icons";
  private lastLayout = "";

  constructor(private readonly items: StackChild[], private readonly controls: { index: number; icon: number; compactIcon?: number }[],
    private readonly titleLength?: number, private readonly fill?: Component) {
    super();
  }

  setStyle(style: "icons" | "text"): void {
    if (this.style !== style) { this.style = style; this.lastLayout = ""; }
  }

  override render(width: number): string[] {
    const textWidth = (index: number): number => {
      const item = this.items[index];
      const component = "component" in item ? item.component : item;
      return (component as Component & { textWidth(): number }).textWidth();
    };
    const layout = `${this.style}:${width}:${this.style === "text" ? this.controls.map(control => textWidth(control.index)).join(",") : ""}`;
    if (layout !== this.lastLayout) {
      this.lastLayout = layout;
      this.clear();
      const entries = this.items.map((item, index) => {
        const entry = "component" in item ? { ...item } : { component: item };
        const control = this.controls.find(candidate => candidate.index === index);
        if (control) {
          entry.basis = this.style === "icons" ? control.icon : textWidth(index);
          entry.minSize = this.style === "icons" ? control.compactIcon ?? entry.basis : entry.basis;
          entry.shrink = this.style === "icons" && control.compactIcon !== undefined ? 1 : 0;
        } else if (this.titleLength !== undefined) {
          entry.minSize = this.style === "icons" ? 1 : this.titleLength;
        }
        return entry;
      });
      if (this.style === "icons") {
        this.addChild(new HStack(entries), { basis: 1, shrink: 0 });
      } else {
        let row: StackChild[] = [];
        let occupied = 0;
        const flush = (): void => {
          if (row.length) {
            const spaced = row.map((item, index) => {
              const entry = "component" in item ? { ...item } : { component: item };
              if (index < row.length - 1) {
                if (typeof entry.basis === "number" && !entry.grow) entry.basis++;
                entry.minSize = (entry.minSize ?? 0) + 1;
              }
              return entry;
            });
            if (this.fill && !row.includes(entries[0])) spaced.push({ component: this.fill, basis: 0, grow: 1 });
            // Keep the last label off the panel's right edge, where the scrollbar sits.
            if (this.fill) spaced.push({ component: this.fill, basis: 1, shrink: 0 });
            this.addChild(new HStack(spaced), { basis: 1, shrink: 0 });
          }
          row = []; occupied = 0;
        };
        for (const [index, entry] of entries.entries()) {
          const control = this.controls.find(candidate => candidate.index === index);
          const size = control ? textWidth(index) : this.titleLength ?? 0;
          if (row.length && occupied + 1 + size > width - (this.fill ? 1 : 0)) flush();
          occupied += (row.length ? 1 : 0) + size;
          row.push(entry);
        }
        flush();
      }
    }
    // Pi and the split surface lay out these rows themselves and read render only for the height.
    // Rendering the rows here would composite every button into a full-width row on every frame.
    return Array<string>(this.children.length).fill("");
  }
}
class TranscriptColumns extends HStack {
  /** Reserve a fixed width for Conversation, independent of its content. */
  sizeConversation(component: Component, width: number): void {
    const entry = this.entries.find(entry => entry.component === component);
    if (entry) entry.basis = width;
  }
}

class TranscriptRows extends VStack {
  /** Limit Conversation while leaving at least one Activity content row. */
  limitConversation(component: Component, height: number, chatMinimum: number, activityMinimum: number): void {
    for (const entry of this.entries) {
      if (entry.component === component) {
        entry.maxSize = height;
        entry.minSize = chatMinimum;
      } else if (entry.minSize !== undefined) entry.minSize = activityMinimum;
    }
  }
}

class TranscriptRoot extends VStack {
  private readonly owned: Component[];

  constructor(children: StackChild[], private readonly unhandled: (event: TuiMouseEvent) => void) {
    super(children);
    this.owned = [...this.children];
  }

  override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
    // Pi offers the root only events no component handled, such as pointer moves outside the split panels.
    this.unhandled(event);
    return undefined;
  }

  unchanged(): boolean {
    return this.children.length === this.owned.length && this.children.every((child, index) => child === this.owned[index]);
  }

  preserveForeignChildren(native: VStack): void {
    for (const entry of this.entries) {
      if (!this.owned.includes(entry.component)) native.addChild(entry.component, entry);
    }
  }
}

class TranscriptPane extends VStack {
  constructor(private readonly header: Component, private readonly view: ScrollView, private readonly height: () => number,
    private readonly widgets?: Component, private readonly widgetsVisible: () => boolean = () => false) {
    super([
      { component: header, basis: "auto", shrink: 0 },
      { component: view, basis: 0, grow: 1, minSize: 1 },
      ...(widgets ? [{ component: widgets, basis: "auto" as const, minSize: 0,
        visible: () => widgetsVisible() }] : []),
    ]);
  }

  override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
    if (event.type !== "wheel") return undefined;
    // Native wheel routing gives any unused delta to the primary panel, Activity.
    // Consume it here so the wheel only moves the panel under the pointer.
    this.view.scrollBy(event.wheelDelta ?? 0);
    return { handled: true, target: {
      component: this, originX: event.screenX - event.x, originY: event.screenY - event.y,
      width: event.width, height: event.height,
    } };
  }

  override render(width: number): string[] {
    // Native layout measures height here, then paints the original header and ScrollView.
    // Empty preview rows avoid composing colored history text in ancestor measurements.
    const headerRows = this.header.render(width).length;
    const contentRows = this.view.children[0].render(this.view.getContentWidth(width)).length;
    const widgetRows = this.widgets && this.widgetsVisible() ? this.widgets.render(width).length : 0;
    const available = Math.max(1, this.height() - headerRows);
    return Array<string>(headerRows + Math.min((widgetRows ? Math.max(1, contentRows) : contentRows) + widgetRows, available)).fill("");
  }
}

/** Project native fullscreen history and transient surfaces without taking ownership of their lifecycle. */
export class TranscriptLayout {
  private host?: NativeTui;
  private original?: Container;
  private mounted?: Component;
  private activity?: ScrollView;
  private chat?: ScrollView;
  /** The scroll view of Activity's Visual view; it shows one visual instead of the tool stream. */
  private visual?: ScrollView;
  private documents?: Record<Pane, NativeDocument>;
  private surface?: SplitSurface;
  private disposeDocuments?: () => void;
  private activePane: Pane = "chat";
  /** Which view of Activity is in the tree. Like zoom, it lasts for the session only. */
  private activityView: "thinking" | "visual" | "bro" = "thinking";
  private visualIndex = 0;
  /** The session's visuals, read once per frame and again between events. */
  private frameVisuals?: ContentEntry[];
  /** The newest visual of the previous frame, and whether this history was read at all yet. */
  private visualSeen?: Component;
  private visualTracked = false;
  /** Extra visuals shared by the session's controllers (plan); read on every frame. */
  private extras?: () => readonly ExtraVisual[];
  private readonly searchShortcut = new PanelSearchShortcut();
  private readonly searchRows: Record<Pane, VStack> = { chat: new VStack(), activity: new VStack() };
  /** The on-demand Bro side view of Activity; absent until /bro open and released by /bro close. */
  private bro?: BroHost;
  private broScroll?: ScrollView;
  private broInput?: Input;
  /** Focusable wrapper around the Bro Input that adds slash-command suggestions and receives keys. */
  private broComposer?: BroSlashComposer;
  private broFocus?: Component | null;
  private broPane?: Component;
  private broHeaderPane?: VStack;
  private broStatusBar?: Component;
  /** The fixed composer and hints under the Bro body; counted in Activity's minimum height. */
  private broFooter?: Component;
  /** One follow-up frame after the Bro body first learns its viewport, so the card's borders fill. */
  private broBodySized = false;
  private mountBro?: (bro: BroHost) => void;
  private updateModels?: () => void;
  private search?: {
    pane: Pane; bar: PanelSearch; document: NativeDocument; view: ScrollView;
    top: number; following: boolean; focus: Component | null;
  };
  private searchVersion = 0;
  private restoreVersion = 0;
  private drag?: { position: number; size: number };
  private failed = false;
  private fallback = false;
  /** How an open Pi window temporarily changes the side-by-side split; the saved layout and zoom stay unchanged. */
  private piWindow?: "combined" | "maximize";
  private autoPaneHeaders = true;
  private automaticHeight = MIN_ROWS;
  private chatHeaderHeight = 0;
  private readonly rejectedRoots = new WeakSet<Component>();
  private rebuild = (): void => {};
  private index?: NativeContentIndex;
  /** The turn under the pointer; a pointer move collects the turn its document reports. */
  private hoverAct?: number;
  private moving?: { turn: number };
  /** The terminal's reported background, which turn colors are mixed into. */
  private terminalBackground?: RgbColor;
  /** Set by `markTerminalStarted()`; terminal queries wait for it. */
  private terminalStarted = false;

  constructor(
    readonly preferences: Preferences,
    private readonly theme: () => Theme,
    private readonly warn: (message: string) => void,
    private readonly save: () => void,
    private readonly timestamps: TranscriptTimestamps,
    private readonly openSettings: () => void,
    private readonly copy?: (text: string | undefined) => void,
    private readonly getTools: () => readonly ToolInfo[] = () => [],
    private readonly nested = new NestedCalls(),
    private readonly getEditor: () => Component | undefined = () => undefined,
    /** Show a problem that stops the split, with a way to report it. */
    private readonly report: (problem: Problem) => void = problem => this.warn("pi-stereo-view-visual " + problem.summary +
      (problem.error === undefined ? "" : ": " + (problem.error instanceof Error ? problem.error.message : String(problem.error)))),
    extras?: () => readonly ExtraVisual[],
  ) {
    if (extras) this.extras = extras;
  }

  /** Share the session's extra visuals (plan, ...); undefined when there are none. */
  setExtras(source: (() => readonly ExtraVisual[]) | undefined): void {
    this.extras = source;
  }

  /** The zoom the split shows: the user's, or Activity while a Pi window maximizes it. */
  private get zoom(): Preferences["zoom"] {
    return this.piWindow === "maximize" ? "activity" : this.preferences.zoom;
  }

  /** Refuse a Pi layout the split cannot use; Pi keeps its own history view. */
  private refuse(reason: string): void {
    this.report({ summary: "split is unavailable: " + reason });
  }

  /**
   * Stop the split after an unexpected error instead of letting it reach Pi's render loop, which would end Pi.
   * The next layout pass shows Pi's own history and dock.
   */
  private fail(error: unknown): void {
    if (this.failed) return;
    this.failed = true;
    this.searchShortcut.dispose();
    this.disposeDocuments?.();
    queueMicrotask(() => {
      this.closeSearch(false);
      this.report({ summary: "split disabled after an error", error });
      this.host?.requestRender();
    });
  }

  private button(label: () => string, action: () => void, enabled = (): boolean => true, background?: () => Color,
    style = () => this.preferences.buttonStyle): Component {
    const button = new MouseRegion(memoized(width => [width, this.theme(), style(), label(), enabled(), background?.()],
      width => new Text(this.theme().style((style() === "icons" ? "[ " + label() + " ]" : "[" + label() + "]").padEnd(width), {
        fg: enabled() ? "accent" : "dim", bg: background?.(),
      }), 0, 0).render(width)), event => {
      if (event.button !== "left") return;
      if (event.type === "press") return { capture: true };
      if (event.type === "click" && enabled() && event.x >= 0 && event.x < event.width && event.y === 0) {
        action();
        return { handled: true, render: true };
      }
      return { handled: true };
    });
    return Object.assign(button, { textWidth: () => visibleWidth(label()) + 2 });
  }

  /** Mount controls only on a compatible native fullscreen history tree. */
  attach(tui: TUI): void {
    if (!isViewportTUI(tui)) {
      this.dispose();
      return;
    }
    const host = tui as unknown as NativeTui;
    if (typeof host.getFocusedComponent !== "function") {
      this.refuse("Pi's focus API is not supported.");
      return;
    }
    if (host.layoutRoot === this.mounted && this.host) {
      const mounted = this.mounted as TranscriptRoot;
      if (mounted.unchanged()) return;
      const original = this.original!;
      mounted.preserveForeignChildren(original as VStack);
      this.dispose();
      this.rejectedRoots.add(original);
      this.refuse("Pi's fullscreen layout is not supported.");
      return;
    }
    const root = host.layoutRoot;
    if (this.host) this.dispose();
    if (root && this.rejectedRoots.has(root)) return;
    if (!root || root.constructor.name !== "VStack" || root.children.length !== 2) {
      if (root) this.rejectedRoots.add(root);
      this.refuse("Pi's fullscreen layout is not supported.");
      return;
    }
    const [transcript, dock] = root.children;
    const scroll = transcript as ScrollView;
    const owner = scroll as unknown as { child?: Component; children: Component[] };
    const document = owner.children?.[0] as Container;
    if (transcript.constructor.name !== "ScrollView" || dock.constructor.name !== "VStack" ||
        document?.constructor.name !== "Container" || owner.child !== document || document.children.length !== 3 ||
        !Array.isArray((document.children[2] as Container)?.children)) {
      this.rejectedRoots.add(root);
      this.refuse("Pi's history document is not supported.");
      return;
    }
    // Route only the known native dock shape. Keep the original untouched for fallback.
    const nativeDock = dock as unknown as { entries: Array<Exclude<StackChild, Component>>; children: Component[] };
    const entries = Array.isArray(nativeDock.entries) ? nativeDock.entries.map(entry => ({ ...entry })) : [];
    const supportedDock = entries.length === 6 && entries.every((entry, i) => entry.component === nativeDock.children[i]) &&
      [2, 4].every(i => entries[i].component.constructor.name === "Container") &&
      entries[3].minSize === 3;
    const above = supportedDock ? entries[2].component as Container : undefined;
    const below = supportedDock ? entries[4].component as Container : undefined;
    const editorSlot = supportedDock && entries[3].component.constructor.name === "Container"
      ? entries[3].component as Container : undefined;
    let projectDialog = false;
    const dialogPresent = (): boolean => {
      const editor = this.getEditor();
      return !!editor && !!editorSlot && editorSlot.children.length === 1 && editorSlot.children[0] !== editor;
    };
    // Updated once per frame, whatever the setting, so a chain of Pi's windows is followed through every swap.
    let piWindowOpen = false;
    const projectedDock = supportedDock ? new VStack(entries.filter((_, i) => i !== 2 && i !== 4).map(entry =>
      entry.component === editorSlot ? { ...entry, visible: () => !projectDialog } : entry)) : undefined;
    // Preserve the original containers and Pi's above/editor/below order. Pi still owns their lifecycle.
    const surfaceTree = above && below ? new VStack([
      above, ...(editorSlot ? [{ component: editorSlot, visible: () => projectDialog }] : []), below,
    ]) : undefined;
    const surfaceView = surfaceTree ? new NativeSurfaceScrollView(surfaceTree, { overscroll: "contain" }) : undefined;
    const widgetsPresent = (): boolean => !!above && !!below && (above.children.length > 1 || below.children.length > 0);
    const surfacePresent = (): boolean => widgetsPresent() || projectDialog;
    const dockUnchanged = (): boolean => supportedDock && nativeDock.entries.length === 6 &&
      nativeDock.entries.every((entry, i) => entry.component === nativeDock.children[i] &&
        Object.keys({ ...entry, ...entries[i] }).every(key =>
          entry[key as keyof typeof entry] === entries[i][key as keyof typeof entry]));
    this.host = host;
    this.original = root;
    this.failed = false;
    // Auto scrollbars overlay one native content column; keep clocks outside it.
    const timestampGutter = (): number => scroll.scrollbar === "auto" ? 1 : 0;
    const showTimestamps = (): boolean => this.preferences.showTimestamps;
    const showCopyButtons = (): boolean => this.preferences.showCopyButtons;
    const metrics = {
      durations: () => this.preferences.showToolDurations,
      usage: () => this.preferences.showModelUsage,
    };
    const index = new NativeContentIndex(document, this.nested, () => this.preferences.nestedTree, metrics.usage);
    this.index = index;
    // With turns off, every turn setting keeps its value but nothing marks, highlights or jumps.
    const on = (): boolean => this.preferences.turns;
    const turns: DocumentTurns = {
      clock: () => on() && this.preferences.turnClock,
      stripe: () => on() ? this.preferences.turnStripe : "off",
      background: () => on() && this.preferences.turnBackground,
      separator: () => on() && this.preferences.turnSeparator,
      mix: () => this.turnMix(),
      color: (turn, layers) => turnColor(this.theme(), turn, this.terminalBackground, this.turnMix(), layers),
      hovered: () => this.hoverEnabled() ? this.hoverAct : undefined,
      hover: turn => { if (this.moving) this.moving.turn = turn; },
      goTo: () => on() ? this.preferences.goTo : "off",
      jump: (from, source) => {
        void this.goTo(from, source).catch(error => this.warn("Could not open the other panel: " + String(error)));
      },
    };
    const activityDocument = new NativeDocument(document, "activity", this.timestamps, this.theme, timestampGutter, showTimestamps,
      () => this.activate("activity"), false, index, this.copy, showCopyButtons,
      () => ({ compact: this.preferences.compactTools, group: this.preferences.groupTools }), this.getTools,
      () => { if (this.activity) this.activity.scrollTo(this.activity.scrollTop, { disableFollow: true }); }, () => this.preferences.buttonStyle, {
        enabled: () => this.preferences.streamTools, delay: () => this.preferences.streamDelay * 1000,
        changed: () => this.host?.requestRender(),
      }, turns, metrics, this.visualHost());
    const chatDocument = new NativeDocument(document, "chat", this.timestamps, this.theme, timestampGutter, showTimestamps,
      () => this.activate("chat"), false, index, this.copy, showCopyButtons, undefined, undefined, undefined, () => this.preferences.buttonStyle,
      undefined, turns, metrics);
    this.documents = { activity: activityDocument, chat: chatDocument };
    this.disposeDocuments = () => {
      activityDocument.dispose();
      chatDocument.dispose();
    };
    // Combined history keeps the original native document, renderer and scroll state.
    const scrollOptions = {
      follow: "end" as const,
      overscroll: "contain" as const,
      scrollbar: scroll.scrollbar,
      scrollbarTrackStyle: scroll.scrollbarTrackStyle,
      scrollbarThumbStyle: scroll.scrollbarThumbStyle,
    };
    this.activity = new PanelScrollView(activityDocument, scrollOptions, () => this.activate("activity"),
      () => this.searchPane() === "activity");
    this.chat = new PanelScrollView(chatDocument, scrollOptions, () => this.activate("chat"), () => this.searchPane() === "chat");
    // Each document renders only the history near its panel's viewport from the previous layout.
    for (const [document, view] of [[activityDocument, this.activity], [chatDocument, this.chat]] as const) {
      document.setViewport(() => view.viewportHeight ?
        { top: view.scrollTop, height: view.viewportHeight, following: view.isFollowingEnd } : undefined, () => this.host?.requestRender());
    }
    // A visual opens from its first row, unlike a history that follows its end.
    this.visual = new PanelScrollView(new VisualDocument(
      () => {
        const entry = this.visualList()[this.visualPosition()];
        return entry?.extra?.widget ?? (entry && visualWidget(entry.source));
      },
      () => this.theme(), () => this.activate("activity"), () => this.setActivityView("thinking")), { ...scrollOptions, follow: "none" },
      () => this.activate("activity"), () => this.activityView === "visual" && this.searchPane() === "activity");
    let historyHeight = 0;
    const hasTopBorder = (pane: Pane): boolean =>
      this.zoom !== null || this.preferences.layout === "columns" ||
      pane === (this.preferences.side === "left" ? "chat" : "activity");
    const toolbarStyle = () => host.terminal.columns < TOOLBAR_TEXT_WIDTH ? "icons" : this.preferences.buttonStyle;
    let projectSurface = false;
    // Every root entry asks in turn during one visibility pass; evaluate the projection once.
    let pass: { width: number; height: number; shown: boolean } | undefined;
    const shown = (viewport: { width: number; height: number }): boolean => {
      if (pass?.width === viewport.width && pass.height === viewport.height) return pass.shown;
      pass = { ...viewport, shown: evaluate(viewport) };
      return pass.shown;
    };
    const evaluate = ({ width, height }: { width: number; height: number }): boolean => {
      // Width-only stack rendering during external-editor handoff has no viewport height bound.
      height = Math.min(height, Math.max(1, host.terminal.rows));
      const previousHeight = historyHeight;
      piWindowOpen = showsPiWindow(editorSlot?.children.length === 1 ? editorSlot.children[0] : undefined, piWindowOpen);
      // A Pi window under half-width Activity would cut its wide lists; give it the full width until it closes.
      this.piWindow = this.preferences.mode === "split" && this.preferences.layout === "columns" && !this.preferences.zoom &&
        this.preferences.piWindows !== "inline" && piWindowOpen ? this.preferences.piWindows : undefined;
      const combinedWindow = this.piWindow === "combined";
      const candidate = !!projectedDock && (widgetsPresent() || dialogPresent()) && dockUnchanged() && !this.failed &&
        this.preferences.mode === "split" && this.zoom !== "chat" && !combinedWindow;
      projectDialog = candidate && dialogPresent();
      toolbar.setStyle(toolbarStyle());
      const toolbarHeight = this.preferences.showToolbar ? toolbar.render(width).length : 0;
      historyHeight = Math.max(0, height - (candidate ? projectedDock : dock).render(width).length - toolbarHeight);
      const search = this.search;
      if (search && previousHeight !== historyHeight) queueMicrotask(() => {
        if (this.search === search) search.bar.reposition();
      });
      const chatWidth = this.zoom || this.preferences.layout === "rows" ? width : Math.min(width - MIN_ACTIVITY - 1,
        Math.max(MIN_CHAT, this.preferences.chatWidth ?? this.defaultWidth(width)));
      const activityWidth = this.zoom || this.preferences.layout === "rows" ? width : width - chatWidth - 1;
      const chatSearch = this.search?.pane === "chat" ? PANEL_SEARCH_ROWS : 0;
      const activitySearch = this.search?.pane === "activity" ? PANEL_SEARCH_ROWS : 0;
      // Bro's composer and hints are fixed rows outside its scroll body; reserve them in Activity's minimum.
      const fixedRows = (pane: Pane, paneWidth: number): number =>
        pane === "activity" && this.activityView === "bro" && this.broFooter
          ? this.broFooter.render(Math.max(1, paneWidth)).length : 0;
      const requiredHistory = (chat: number, activity: number): number =>
        this.zoom ? (this.zoom === "chat" ? chat : activity) :
          this.preferences.layout === "columns" ? Math.max(chat, activity) : chat + activity + 1;
      const paneMinimum = (minimum: number, headerRows: number, searchRows: number): number =>
        Math.max(minimum + searchRows, headerRows + 1);
      if (this.preferences.showPaneHeaders === "auto") {
        // A low threshold must not make the split fall back just because headers cannot fit.
        const withHeader = (pane: Pane, label: ButtonStack, paneWidth: number, searchRows: number): number =>
          paneMinimum(MIN_ROWS, searchRows + label.render(Math.max(1, paneWidth)).length + 1 + Number(hasTopBorder(pane)) +
            fixedRows(pane, paneWidth), searchRows);
        this.autoPaneHeaders = historyHeight >= this.preferences.autoPaneHeaderRows &&
          historyHeight >= requiredHistory(withHeader("chat", chatLabel, chatWidth, chatSearch),
            withHeader("activity", activityLabel, activityWidth, activitySearch));
      }
      const minimum = this.minimumPaneHeight();
      this.automaticHeight = Math.max(minimum, Math.floor(historyHeight / 2));
      const chatHeaderRows = chatHeader.render(Math.max(1, chatWidth)).length;
      const activityHeaderRows = shownActivityHeader().render(Math.max(1, activityWidth)).length;
      const activityChromeRows = activityHeaderRows + fixedRows("activity", activityWidth);
      this.chatHeaderHeight = chatHeaderRows - chatSearch;
      const chatMin = paneMinimum(minimum, chatHeaderRows, chatSearch);
      const activityMin = paneMinimum(minimum, activityChromeRows, activitySearch);
      const minimumWidth = !this.zoom && this.preferences.layout === "columns" ? MIN_CHAT + MIN_ACTIVITY + 1 : MIN_CHAT;
      // A Pi window shown in combined history counts as not fitting: Pi's own history and dock take the screen.
      const fits = !combinedWindow && width >= minimumWidth && historyHeight >= requiredHistory(chatMin, activityMin);
      this.fallback = this.preferences.mode === "split" && !fits;
      projectSurface = candidate && fits;
      if (this.search && (this.fallback || this.failed || this.preferences.mode !== "split" ||
        (this.zoom && this.zoom !== this.search.pane))) this.closeSearch(false);
      this.searchShortcut.sync(!this.failed && this.preferences.mode === "split" && fits);
      if (this.failed) return false;
      try {
        if (this.preferences.mode !== "split" || !fits) return false;
        // Both panels project the same native history and supported content kinds.
        activityDocument.check();
        if (projectSurface && surfaceTree && surfacePresent()) {
          const widgetWidth = activityWidth;
          const chatLimit = Math.max(chatMin, Math.min((this.preferences.chatHeight ?? this.automaticHeight) + chatSearch,
            historyHeight - activityMin - 1));
          const activityHeight = this.zoom || this.preferences.layout === "columns" ? historyHeight :
            historyHeight - 1 - Math.min(chatLimit, Math.max(chatMin, chatPane.render(width).length));
          // Do not clip opaque interactive surfaces: their own wheel handlers may consume scrolling.
          // If the entire surface cannot fit, leave Pi's original dock available instead.
          const budget = Math.max(0, activityHeight - shownActivityHeader().render(widgetWidth).length -
            fixedRows("activity", widgetWidth));
          if (surfaceTree.render(widgetWidth).length > budget) {
            projectSurface = false;
            this.fallback = true;
            return false;
          }
        }
        this.activity?.setScrollbar(scroll.scrollbar);
        this.visual?.setScrollbar(scroll.scrollbar);
        this.chat?.setScrollbar(scroll.scrollbar);
        columns.sizeConversation(chatPane, this.preferences.chatWidth ?? this.defaultWidth(width));
        // Keep short Conversation intact; shrink Activity first when history fills up.
        rows.limitConversation(chatPane, Math.max(chatMin,
          Math.min((this.preferences.chatHeight ?? this.automaticHeight) + chatSearch,
            historyHeight - activityMin - 1)), chatMin, activityMin);
        return true;
      } catch (error) {
        projectSurface = false;
        this.fail(error);
        return false;
      }
    };
    const toolbarButton = (label: () => string, action: () => void, enabled?: () => boolean): Component =>
      this.button(label, action, enabled, undefined, () => host.terminal.columns < TOOLBAR_ICON_WIDTH ? "text" : toolbarStyle());
    const toolbar = new ButtonStack([
      toolbarButton(() => this.paneHeadersVisible ? "⌃" : "⌄", () => this.togglePaneHeaders()),
      toolbarButton(
        () => this.preferences.mode === "combined" || this.fallback || this.failed ? (toolbarStyle() === "icons" ? "◫" : "Split") : (toolbarStyle() === "icons" ? "▣" : "Combine"),
        () => this.toggle(), () => !this.fallback && !this.failed,
      ),
      toolbarButton(
        () => this.preferences.layout === "columns" ? (toolbarStyle() === "icons" ? "▤" : "Rows") : (toolbarStyle() === "icons" ? "▥" : "Columns"),
        () => this.setLayout(this.preferences.layout === "columns" ? "rows" : "columns"), () => !this.failed,
      ),
      toolbarButton(
        () => toolbarStyle() === "icons" ? (this.preferences.layout === "columns" ? "↔" : "↕") : "Swap", () => this.swap(),
        () => this.preferences.mode === "split" && !this.zoom && !this.fallback && !this.failed,
      ),
      toolbarButton(() => toolbarStyle() === "icons" ? "≡" : "Settings", this.openSettings),
    ], [
      { index: 0, icon: 6, compactIcon: 3 },
      { index: 1, icon: 6, compactIcon: 3 },
      { index: 2, icon: 6, compactIcon: 3 },
      { index: 3, icon: 6, compactIcon: 3 },
      { index: 4, icon: 5, compactIcon: 3 },
    ]);
    const pane = (title: string, target: Pane, view: ScrollView) => {
      const hue = target === "chat" ? rgbColor(104, 158, 115) : rgbColor(107, 152, 190);
      let colors: { inputs: unknown[]; palette: { fill: Color; text: Color; border: Color } } | undefined;
      // Mixed colors keep their identity while the theme is unchanged, so memoized controls can compare them.
      const palette = () => {
        const theme = this.theme();
        const inputs = [theme, theme.colors.customMessageBg, theme.colors.text, theme.colors.border];
        if (!colors || !sameValues(colors.inputs, inputs)) colors = { inputs, palette: {
          fill: mixColors(theme.colors.customMessageBg, hue, 0.15, "srgb"),
          text: mixColors(theme.colors.text, hue, 0.25),
          border: mixColors(theme.colors.border, hue, 0.3),
        } };
        return colors.palette;
      };
      const line = memoized(width => [width, this.theme(), palette()],
        width => [this.theme().style("─".repeat(width), { fg: palette().border })]);
      const label = new ButtonStack([
        { component: new MouseRegion(memoized(width => [width, this.theme(), palette(), this.searchPane() === target],
          width => new Text(this.theme().style(truncateToWidth(width < title.length + 3 ? title : " " + (this.searchPane() === target ? "● " : " ") + title, width, "").padEnd(width), {
            fg: this.searchPane() === target ? "accent" : palette().text, bg: palette().fill,
          }), 0, 0).render(width)), event => {
          if (event.button === "left" && (event.type === "press" || event.type === "click")) {
            this.activate(target);
            return { handled: true, render: true };
          }
          return undefined;
        }), basis: 0, grow: 1, minSize: title.length },
        ...(target === "activity" ? [
          { component: this.button(
            () => this.preferences.compactTools ? (this.preferences.buttonStyle === "icons" ? "⊞" : "Full tools") : (this.preferences.buttonStyle === "icons" ? "⊟" : "Compact tools"),
            () => {
              this.activate("activity");
              this.setCompactTools(!this.preferences.compactTools);
            }, () => true, () => palette().fill),
          basis: 6, minSize: 5, shrink: 1 },
          // Named for the view a click brings up, as the tools toggle is.
          { component: this.button(
            () => this.activityView === "visual" ? (this.preferences.buttonStyle === "icons" ? "⋯" : "Thinking")
              : (this.preferences.buttonStyle === "icons" ? "◈" : "Visual"),
            () => this.setActivityView(this.activityView === "visual" ? "thinking" : "visual"),
          ), basis: 8, minSize: 5, shrink: 1 },
        ] : []),
        { component: this.button(() => this.preferences.buttonStyle === "icons" ? "⌕" : "Find", () => {
          this.activate(target);
          this.openSearch(target);
        }, () => true, () => palette().fill), basis: TOOLBAR_BUTTON_WIDTH + 1, minSize: TOOLBAR_BUTTON_WIDTH, shrink: 1 },
        { component: this.button(
          () => this.zoom === target ? (this.preferences.buttonStyle === "icons" ? "↙" : "Restore") : (this.preferences.buttonStyle === "icons" ? "↗" : "Maximize"),
          // A Pi window's temporary zoom ends when the window closes, not by Restore.
          () => this.maximize(target), () => !this.piWindow, () => palette().fill,
        ), basis: 5, shrink: 0 },
      ], target === "activity" ? [
        { index: 1, icon: 6 },
        { index: 2, icon: 5 },
        { index: 3, icon: 6 },
        { index: 4, icon: 5 },
      ] : [
        { index: 1, icon: 6 },
        { index: 2, icon: 5 },
      ], title.length, memoized(width => [width, this.theme(), palette()],
        width => [this.theme().style(" ".repeat(width), { bg: palette().fill })]));
      const header = new VStack([
        { component: line, basis: 1, shrink: 0, visible: () => this.paneHeadersVisible && hasTopBorder(target) },
        { component: label, basis: "auto", shrink: 0, visible: () => this.paneHeadersVisible },
        { component: line, basis: 1, shrink: 0, visible: () => this.paneHeadersVisible },
        { component: this.searchRows[target], basis: "auto", shrink: 0,
          visible: () => this.search?.pane === target },
      ]);
      const component = new TranscriptPane(header, view, () => historyHeight,
        target === "activity" ? surfaceView : undefined, () => projectSurface && surfacePresent());
      return { component, header, label, line };
    };
    const { component: activityPane, header: activityHeader, label: activityLabel, line: activityLine } = pane("Activity", "activity", this.activity);
    const { component: chatPane, header: chatHeader, label: chatLabel } = pane("Conversation", "chat", this.chat);
    // The Visual view takes Activity's place under the same title row; only one of the two is in the tree.
    // As in the title row, each button says its width; a padded one would measure as wide as the row.
    const visualBrowser = new HStack([
      { component: this.button(() => "‹", () => this.stepVisual(-1), () => this.visualPosition() > 0), basis: 5, shrink: 0 },
      { component: memoized(width => [width, this.theme(), this.visualPosition(), this.visualList().length],
        width => [this.theme().fg("muted", ` ${this.visualPosition() + 1}/${this.visualList().length} `)]) },
      { component: this.button(() => "›", () => this.stepVisual(1), () => this.visualPosition() < this.visualList().length - 1), basis: 5, shrink: 0 },
    ]);
    const visualHeader = new VStack([
      { component: activityLine, basis: 1, shrink: 0, visible: () => this.paneHeadersVisible && hasTopBorder("activity") },
      { component: activityLabel, basis: "auto", shrink: 0, visible: () => this.paneHeadersVisible },
      { component: activityLine, basis: 1, shrink: 0, visible: () => this.paneHeadersVisible },
      { component: visualBrowser, basis: "auto", shrink: 0, visible: () => this.paneHeadersVisible && this.visualList().length > 1 },
      { component: this.searchRows.activity, basis: "auto", shrink: 0, visible: () => this.search?.pane === "activity" },
    ]);
    const visualPane = new TranscriptPane(visualHeader, this.visual!, () => historyHeight,
      surfaceView, () => projectSurface && surfacePresent());
    // The Bro window owns its chrome only while it is open: the scroll view, composer, card borders and
    // fixed footer are created by mountBro and dropped again by closeBro.
    const cardRow = (line: string, inner: number): string => {
      const fitted = truncateToWidth(line, inner, "…");
      return this.theme().fg("border", "│") + " " + fitted +
        " ".repeat(Math.max(0, inner - visibleWidth(fitted))) + " " + this.theme().fg("border", "│");
    };
    const ruleRow = (left: string, right: string): Component => ({
      render: width => [this.theme().fg("border", left + "─".repeat(Math.max(0, width - 2)) + right)],
      invalidate: () => {},
    });
    const mountBro = (bro: BroHost): void => {
      if (this.broScroll) return;
      const border = (text: string): string => this.theme().fg("border", text);
      const widthSafe = (line: string, inner: number): string => {
        const fitted = truncateToWidth(line, inner, "…");
        return fitted + " ".repeat(Math.max(0, inner - visibleWidth(fitted)));
      };
      const body: Component = {
        render: width => {
          const inner = Math.max(1, width - 4);
          const rows = bro.document.render(inner).map(line => cardRow(line, inner));
          // Keep the card's side borders down to the composer even when the transcript is short.
          const viewport = this.broScroll?.viewportHeight ?? 0;
          if (viewport > 0) while (rows.length < viewport) rows.push(cardRow("", inner));
          else if (!this.broBodySized) {
            // The first frame lays the ScrollView out after this render; one more frame fills the card.
            this.broBodySized = true;
            queueMicrotask(() => this.host?.requestRender());
          }
          return rows;
        },
        invalidate: () => bro.document.invalidate?.(),
        handleMouse: event => bro.document.handleMouse?.(event),
      };
      const scroll = new PanelScrollView(body, { ...scrollOptions }, () => this.activate("activity"),
        () => this.activityView === "bro" && this.searchPane() === "activity");
      this.broScroll = scroll;
      const input = new Input({ prompt: "> ", placeholder: "Ask Bro…" });
      this.broInput = input;
      input.onSubmit = (value: string) => {
        const text = value.trim();
        input.setValue("");
        if (text) { this.activate("activity"); this.bro?.submit(text); }
      };
      input.onEscape = () => this.bro?.close();
      const composerTheme: BroComposerTheme = {
        selected: text => this.theme().fg("accent", this.theme().bold(text)),
        description: text => this.theme().fg("dim", text),
        hint: text => this.theme().fg("dim", text),
      };
      const composer = new BroSlashComposer(input, () => composerTheme, cardRow);
      this.broComposer = composer;
      const hint = "Enter send · Esc close · ↑↓/PgUp/PgDn scroll · /model /clear /close";
      const slashHint = "↑↓ choose · Tab complete · Enter run · Esc dismiss";
      const hintRow: Component = {
        render: width => {
          const inner = Math.max(1, width - 4);
          const text = composer.suggestions().length > 0 ? slashHint : hint;
          return wrapTextWithAnsi(this.theme().fg("dim", text), inner).map(line => cardRow(line, inner));
        },
        invalidate: () => {},
      };
      // The card's title bar: Bro, its own model, the conversation-only label, the running clock and hidden rows.
      const statusBar: Component = {
        render: width => {
          let status: BroStatusLine = { model: "", mode: "", running: false, seconds: 0, frame: 0 };
          try { status = bro.status(); } catch { /* the controller was released */ }
          const theme = this.theme();
          const inner = Math.max(1, width - 4);
          const contentHeight = Math.max(0, Number(Reflect.get(scroll, "contentHeight")) || 0);
          const viewport = scroll.viewportHeight;
          const top = Math.min(scroll.scrollTop, Math.max(0, contentHeight - viewport));
          const above = contentHeight > viewport ? Math.max(0, top) : 0;
          const below = contentHeight > viewport ? Math.max(0, contentHeight - viewport - top) : 0;
          const scrollInfo = above || below ? theme.fg("dim", ` · ↑${above} ↓${below}`) : "";
          const spinner = BRO_SPINNER[status.frame % BRO_SPINNER.length];
          const running = status.running ? theme.fg("accent", theme.bold(` · ${spinner} Working… ${status.seconds}s`)) : "";
          const title = theme.fg("accent", theme.bold("Bro"));
          // Reserve room for the running clock first, so narrow cards trim the model/mode labels instead of
          // clipping the spinner or its elapsed seconds; the scroll hint is added only when it still fits.
          let labelRoom = Math.max(0, inner - visibleWidth(title) - visibleWidth(running));
          let labels = "";
          for (const label of [status.model ? " · " + status.model : "", status.mode ? " · " + status.mode : ""]) {
            if (!label) continue;
            const labelWidth = visibleWidth(label);
            if (labelWidth <= labelRoom) {
              labels += theme.fg("dim", label);
              labelRoom -= labelWidth;
            } else if (!labels && labelRoom > 0) {
              labels += theme.fg("dim", truncateToWidth(label, labelRoom, "…"));
              labelRoom = 0;
            }
          }
          let content = title + labels;
          if (running && visibleWidth(content) + visibleWidth(running) <= inner) content += running;
          if (scrollInfo && visibleWidth(content) + visibleWidth(scrollInfo) <= inner) content += scrollInfo;
          content = truncateToWidth(content, inner, "…");
          const fill = "─".repeat(Math.max(0, inner - visibleWidth(content)));
          return [border("┌─") + content + border(fill + "─┐")];
        },
        invalidate: () => {},
      };
      const footer = new VStack([
        ...(surfaceView ? [{ component: surfaceView, basis: "auto" as const, shrink: 0,
          visible: () => projectSurface && surfacePresent() }] : []),
        { component: ruleRow("├", "┤"), basis: "auto", shrink: 0 },
        { component: composer, basis: "auto", shrink: 0 },
        { component: hintRow, basis: "auto", shrink: 0 },
        { component: ruleRow("└", "┘"), basis: "auto", shrink: 0 },
      ]);
      const header = new VStack([
        { component: activityLine, basis: 1, shrink: 0, visible: () => this.paneHeadersVisible && hasTopBorder("activity") },
        { component: activityLabel, basis: "auto", shrink: 0, visible: () => this.paneHeadersVisible },
        { component: activityLine, basis: 1, shrink: 0, visible: () => this.paneHeadersVisible },
        { component: statusBar, basis: "auto", shrink: 0 },
        { component: this.searchRows.activity, basis: "auto", shrink: 0, visible: () => this.search?.pane === "activity" },
      ]);
      this.broStatusBar = statusBar;
      this.broFooter = footer;
      this.broHeaderPane = header;
      this.broPane = new TranscriptPane(header, scroll, () => historyHeight, footer, () => true);
    };
    this.mountBro = mountBro;
    const shownActivityHeader = (): VStack =>
      this.activityView === "visual" ? visualHeader : this.activityView === "bro" && this.broHeaderPane ? this.broHeaderPane : activityHeader;
    const activityPaneFor = (): Component =>
      this.activityView === "visual" ? visualPane : this.activityView === "bro" && this.broPane ? this.broPane : activityPane;
    const divider = (axis: "columns" | "rows"): Component => new MouseRegion(memoized(width => [width, host.terminal.rows, this.theme()],
      width => axis === "columns" ?
        Array.from({ length: host.terminal.rows }, () => this.theme().fg("dim", "║")) :
        [this.theme().fg("dim", "═".repeat(width))]), event => {
      if (event.button !== "left" && event.type !== "release") return;
      const position = axis === "columns" ? event.screenX : event.screenY;
      if (event.type === "press") {
        const before = this.preferences.side === "left";
        const size = axis === "columns" ?
          (before ? position : host.terminal.columns - position - 1) :
          this.currentHeight();
        this.drag = { position, size };
        return { capture: true };
      }
      if (event.type === "drag" && this.drag) {
        const delta = position - this.drag.position;
        const size = this.drag.size + (this.preferences.side === "left" ? delta : -delta);
        if (axis === "columns") this.setWidth(size, false);
        else this.setHeight(size, false);
        return { handled: true };
      }
      if (event.type === "release" && this.drag) {
        this.drag = undefined;
        this.save();
        return { handled: true };
      }
      return undefined;
    });
    const columnDivider = divider("columns");
    const rowDivider = divider("rows");
    const columns = new TranscriptColumns();
    const rows = new TranscriptRows();
    this.rebuild = (): void => {
      toolbar.setStyle(toolbarStyle());
      for (const label of [chatLabel, activityLabel]) label.setStyle(this.preferences.buttonStyle);
      for (const [stack, axis] of [[columns, "columns"], [rows, "rows"]] as const) {
        stack.clear();
        const minimum = axis === "columns" ? MIN_CHAT : this.minimumPaneHeight();
        const chatEntry = {
          component: chatPane, basis: axis === "columns" ? this.preferences.chatWidth ?? MIN_CHAT : "auto" as const,
          maxSize: axis === "rows" ? this.preferences.chatHeight ?? undefined : undefined,
          minSize: minimum, shrink: axis === "columns" ? 1 : 0,
        };
        const activityEntry = {
          component: activityPaneFor(), basis: axis === "columns" ? 0 : "auto" as const,
          grow: axis === "columns" ? 1 : 0, minSize: axis === "columns" ? MIN_ACTIVITY : minimum,
        };
        const first = this.preferences.side === "left" ? chatEntry : activityEntry;
        const second = this.preferences.side === "left" ? activityEntry : chatEntry;
        stack.addChild(first.component, first);
        stack.addChild(axis === "columns" ? columnDivider : rowDivider, { basis: 1, shrink: 0 });
        stack.addChild(second.component, second);
      }
    };
    if (this.bro) this.mountBro(this.bro);
    this.rebuild();
    const surface = new SplitSurface(host, {
      model: () => {
        const zoom = this.zoom;
        if (zoom) return { component: zoom === "chat" ? chatPane : activityPaneFor(),
          fill: false, minSize: this.minimumPaneHeight() };
        return this.preferences.layout === "columns" ? { component: columns, fill: true, minSize: 1 } : { component: rows, fill: false, minSize: 1 };
      },
      height: () => historyHeight,
      active: () => {
        const pane = this.searchPane();
        return pane === "chat" ? this.chat : pane === "activity" ? this.activityScroll() : undefined;
      },
      failed: error => this.fail(error),
      pointer: {
        start: () => { this.moving = { turn: 0 }; },
        end: () => {
          const turn = this.moving?.turn ?? 0;
          this.moving = undefined;
          this.setHover(turn);
        },
        leave: () => this.setHover(0),
      },
    });
    const updateModels = (): void =>
      surface.setModels([columns, rows, activityPane, visualPane, ...(this.broPane ? [this.broPane] : []), chatPane]);
    updateModels();
    this.updateModels = updateModels;
    this.surface = surface;
    const mounted = new TranscriptRoot([
      { component: toolbar, basis: "auto", shrink: 0, visible: () => {
        // Start the frame on the first visibility check, even when the toolbar is hidden.
        pass = undefined;
        // An error here would reach Pi's render loop and end Pi; stop the split instead.
        try {
          this.timestamps.beginFrame();
          // Combined history draws Pi's own document, so the shared index waits until the split is shown again.
          // Pi-Bolt can then keep releasing the settled messages it draws itself.
          if (this.preferences.mode === "split" && !this.failed) {
            index.beginFrame();
            activityDocument.beginFrame(true);
            chatDocument.beginFrame(true);
            this.readVisuals();
          }
        } catch (error) {
          this.fail(error);
        }
        return this.preferences.showToolbar;
      } },
      { component: {
        render: width => [this.theme().style("─".repeat(width), { fg: this.theme().colors.border })],
        invalidate() {},
      }, basis: 1, shrink: 0, visible: viewport => this.preferences.showToolbar && !shown(viewport) },
      // The split paints as one full-width row block; the proxy gives Pi's keyboard scrolling the active panel.
      { component: surface, basis: "auto", minSize: 1, visible: viewport => shown(viewport) },
      { component: surface.proxy, basis: 0, shrink: 0, visible: viewport => shown(viewport) },
      { component: transcript, basis: 0, grow: 1, minSize: 1, visible: viewport => !shown(viewport) },
      ...(projectedDock ? [{ component: projectedDock, basis: "auto" as const, shrink: 0, minSize: 1,
        visible: () => projectSurface }] : []),
      { component: dock, basis: "auto", shrink: 0, minSize: 1, visible: () => !projectSurface },
    ], event => surface.unhandled(event));
    this.mounted = mounted;
    host.setLayoutRoot(mounted);
    host.requestRender();
    if (this.terminalStarted) this.queryBackground(host);
  }

  /**
   * Pi's terminal has started, so terminal queries can be sent. An early layout mounts before that start, and a
   * query sent then answers ahead of Pi's own start queries: Pi takes that answer for its own and misses the
   * terminal's support for program status (OSC 7501) and keyboard protocols.
   */
  markTerminalStarted(): void {
    this.terminalStarted = true;
    if (this.host) this.queryBackground(this.host);
  }

  /** Ask the terminal for its background once; turn colors use a guess from the theme until it answers. */
  private queryBackground(host: NativeTui): void {
    if (this.terminalBackground || typeof host.queryTerminalColors !== "function") return;
    void host.queryTerminalColors({ timeoutMs: 1000 }).then(colors => {
      if (!colors.background || this.host !== host) return;
      this.terminalBackground = colors.background;
      host.requestRender();
    }, () => {});
  }

  /** Pi reports pointer motion for hover only outside terminal multiplexers and with its mouse support on. */
  hoverAvailable(): boolean {
    return pointerMotionAvailable(this.host);
  }

  /** Hover highlighting is on, with turns, and the terminal reports pointer motion. */
  private hoverEnabled(): boolean {
    return this.preferences.turns && this.preferences.turnHover && this.hoverAvailable();
  }

  /** Highlight another turn; pointer moves within one turn render nothing. */
  private setHover(turn: number): void {
    const next = turn || undefined;
    if (next === this.hoverAct) return;
    this.hoverAct = next;
    if (this.hoverEnabled()) this.host?.requestRender();
  }

  /** Scroll the other panel to the same point of history as a block, returning from a zoomed panel first. */
  async goTo(from: Pane, source: Component): Promise<void> {
    const target = this.index?.counterpart(source, from);
    // The other panel stays hidden while a Pi window maximizes Activity.
    if (!target || !this.searchPane() || this.piWindow) return;
    const pane: Pane = from === "chat" ? "activity" : "chat";
    // Activity's point of history is in the tool stream, which the Visual view replaces.
    if (pane === "activity" && this.activityView !== "thinking") this.setActivityView("thinking");
    if (this.preferences.zoom) {
      this.preferences.zoom = null;
      this.changed(false);
      // The restored panel needs a layout pass for its viewport.
      await setImmediate();
    }
    const document = this.documents?.[pane];
    const view = pane === "chat" ? this.chat : this.activity;
    if (!document || !view || !this.searchPane()) return;
    this.activate(pane);
    const row = document.locate(target);
    if (row === undefined) return;
    view.scrollTo(Math.max(0, row - 1), { disableFollow: true });
    this.host?.requestRender();
  }

  private activate(pane: Pane): void {
    if (this.activePane === pane) return;
    this.activePane = pane;
    this.host?.requestRender();
  }

  /** Choose the last interacted pane only while a supported split is mounted. */
  searchPane(): Pane | undefined {
    if (!this.host || this.host.layoutRoot !== this.mounted || this.failed || this.fallback ||
      this.preferences.mode !== "split") return undefined;
    return this.zoom ?? this.activePane;
  }

  /** Offer block copying only from a currently visible split panel. */
  copyBlocks(): ReturnType<NativeDocument["copyBlocks"]> {
    const pane = this.searchPane();
    return pane ? this.documents?.[pane].copyBlocks() ?? [] : [];
  }
  private canFocusSearch(): boolean {
    const focused = this.host?.getFocusedComponent();
    if (!focused || focused === this.search?.bar.input) return true;
    const editor = this.getEditor();
    if (editor) return focused === editor;
    const dock = this.original?.children[1];
    const pending = dock ? [dock] : [];
    const visited = new Set<Component>();
    while (pending.length) {
      const component = pending.pop()!;
      if (component === focused) return true;
      if (visited.has(component)) continue;
      visited.add(component);
      if (component instanceof Container) pending.push(...component.children);
    }
    return false;
  }

  /** Open the inline field, or leave another active interface's focus untouched. */
  openSearch(pane: Pane): boolean {
    const host = this.host;
    const document = this.documents?.[pane];
    const view = pane === "chat" ? this.chat : this.activity;
    // Search runs over the tool stream, which the Visual and Bro views replace.
    if (pane === "activity" && this.activityView !== "thinking") this.setActivityView("thinking");
    if (!host || !document || !view || !this.searchPane() || !this.canFocusSearch()) return false;
    if (this.search?.pane === pane) {
      this.search.bar.focus();
      host.requestRender();
      return true;
    }
    this.closeSearch();
    this.activate(pane);
    const bar = new PanelSearch(() => document.searchEntries(), host, this.theme, (hit, query) => {
      const version = ++this.searchVersion;
      if (!hit) {
        document.clearSearch();
        host.requestRender();
        return;
      }
      void this.jumpToSearch(pane, hit, query, () => this.search?.bar === bar && this.searchVersion === version)
        .catch(error => this.warn("Could not navigate search: " + String(error)));
    }, () => this.closeSearch(), this.preferences.buttonStyle);
    this.search = { pane, bar, document, view, top: view.scrollTop, following: view.isFollowingEnd,
      focus: host.getFocusedComponent() };
    this.searchRows[pane].addChild(bar);
    bar.focus();
    host.requestRender();
    return true;
  }

  /** Rebuild the open search index only after saved history changes. */
  refreshSearch(): void { this.search?.bar.markDirty(); }

  /** Remove transient search state and optionally restore pre-search scrolling. */
  closeSearch(restore = true): void {
    if (!restore) this.restoreVersion++;
    const restoreVersion = this.restoreVersion;
    const search = this.search;
    const host = this.host;
    if (!search || !host) return;
    this.search = undefined;
    this.searchVersion++;
    this.searchRows[search.pane].clear();
    search.document.clearSearch();
    search.bar.retire(() => {
      if (host.getFocusedComponent() === search.bar.input) {
        host.setFocus(search.focus);
        host.requestRender();
      }
    });
    if (host.getFocusedComponent() === search.bar.input) host.setFocus(search.focus);
    host.requestRender();
    if (!restore) return;
    // Removing the row changes viewport height. Restore after native layout settles.
    void setImmediate().then(() => {
      if (this.restoreVersion !== restoreVersion || this.host !== host ||
        this.documents?.[search.pane] !== search.document || this.search?.pane === search.pane) return;
      if (search.following) search.view.scrollToEnd();
      else search.view.scrollTo(search.top, { disableFollow: true });
      host.requestRender();
    });
  }

  /** Reveal and scroll one current result, leaving the other panel alone. */
  async jumpToSearch(pane: Pane, hit: SearchHit, query = "", current = (): boolean => true): Promise<void> {
    const document = this.documents?.[pane];
    const view = pane === "chat" ? this.chat : this.activity;
    if (!document || !view || !this.searchPane() || !current() || !document.reveal(hit, query)) return;
    this.activate(pane);
    this.host?.requestRender();
    await setImmediate();
    if (!current() || this.documents?.[pane] !== document || !this.searchPane() || !document.containsSearchHit(hit)) return;
    let row = document.searchRow(hit);
    if (row === undefined) {
      document.showSearchExcerpt(hit);
      this.host?.requestRender();
      await setImmediate();
      if (!current() || this.documents?.[pane] !== document || !this.searchPane() || !document.containsSearchHit(hit)) return;
      row = document.searchRow(hit);
    }
    if (row === undefined) {
      this.warn("The selected search result is no longer in the current history.");
      return;
    }
    view.scrollTo(Math.max(0, row - Math.min(2, Math.max(0, view.viewportHeight - 1))), { disableFollow: true });
    this.host?.requestRender();
  }
  private changed(persist = true): void {
    this.searchShortcut.sync(Boolean(this.searchPane()));
    this.rebuild();
    this.host?.requestRender();
    if (persist) this.save();
  }

  /** The turn marks' mix strengths, as the palette reads them. */
  private turnMix(): TurnMix {
    const { turnClockMix: clock, turnStripeMix: stripe, turnBackgroundMix: background, turnHoverMix: hover, turnHoverColor } = this.preferences;
    // One hover color for every turn, or each turn's own hue.
    return { clock, stripe, background, hover, hoverColor: parseHex(turnHoverColor) };
  }

  /** Turn the whole turn feature on or off, or change one of its marks or strengths. */
  setTurnMark<Key extends TurnMarkSetting>(key: Key, value: Preferences[Key]): void {
    this.preferences[key] = value;
    this.changed();
  }

  /** Highlight the turn under the pointer in both panels. */
  setTurnHover(hover: boolean): void {
    this.preferences.turnHover = hover;
    this.changed();
  }

  /** Open the other panel from a block's clock, its button, both or neither. */
  setGoTo(goTo: Preferences["goTo"]): void {
    this.preferences.goTo = goTo;
    this.changed();
  }

  /** Choose how Pi's own windows open while the panels are side by side. */
  setPiWindows(piWindows: Preferences["piWindows"]): void {
    this.preferences.piWindows = piWindows;
    this.changed();
  }

  /** Show or hide clock rows without changing their recorded source times. */
  setTimestamps(show: boolean): void {
    this.preferences.showTimestamps = show;
    this.changed();
  }

  /** Show or hide the recorded metrics attached by the split view. */
  setMetric(metric: "showToolDurations" | "showModelUsage", show: boolean): void {
    this.preferences[metric] = show;
    this.changed();
  }

  /** Hide copy icons without disabling the keyboard copy picker. */
  setCopyButtons(show: boolean): void {
    this.preferences.showCopyButtons = show;
    this.changed();
  }

  /** Change the visibility or Auto threshold of layout controls. */
  setChrome(settings: Partial<Pick<Preferences, "showToolbar" | "showPaneHeaders" | "autoPaneHeaderRows">>): void {
    Object.assign(this.preferences, settings);
    this.changed();
  }

  /** Leave Auto and set an explicit choice opposite to the current visibility. */
  togglePaneHeaders(): void {
    this.setChrome({ showPaneHeaders: !this.paneHeadersVisible });
  }

  /** Hide both controls if both were shown, or restore both otherwise. */
  toggleChrome(): void {
    const show = !this.preferences.showToolbar || !this.paneHeadersVisible;
    this.setChrome({ showToolbar: show, showPaneHeaders: show });
  }

  /** Change the presentation of toolbar, header and copy controls. */
  setButtonStyle(style: "icons" | "text"): void {
    this.preferences.buttonStyle = style;
    this.changed();
  }

  /** Project tool calls as dense rows while retaining their full search and copy text. */
  setCompactTools(compact: boolean): void {
    this.preferences.compactTools = compact;
    this.changed();
  }

  /** Merge adjacent calls of one tool in one state under a counted header, with or without compact rows. */
  setGroupTools(group: boolean): void {
    this.preferences.groupTools = group;
    this.changed();
  }

  /** Show nested calls as a tree, or keep the parent's native output panel. */
  setNestedTree(tree: boolean): void {
    this.preferences.nestedTree = tree;
    this.changed();
  }

  /** Show the latest tool calls in full while Compact or Group would hide them, until they have been finished for the delay. */
  setStreamTools(stream: boolean): void {
    this.preferences.streamTools = stream;
    this.changed();
  }

  /** Seconds a finished streamed call stays in full before collapsing. */
  setStreamDelay(seconds: number): void {
    this.preferences.streamDelay = Math.max(1, Math.min(300, Math.trunc(seconds)));
    this.changed();
  }

  /** Bring the Visual view up for each new visual, or keep the tool stream until switched. */
  setVisualAutoShow(show: boolean): void {
    this.preferences.visualAutoShow = show;
    this.changed();
  }
  private defaultWidth(width: number): number {
    return Math.max(MIN_CHAT, Math.floor((width - 1) * 0.2));
  }

  /** Set the requested conversation width without discarding the stacked height. */
  setWidth(width: number, persist = true): void {
    this.preferences.chatWidth = Math.max(MIN_CHAT, Math.min(240, Math.trunc(width)));
    this.changed(persist);
  }

  private get paneHeadersVisible(): boolean {
    const mode = this.preferences.showPaneHeaders;
    return mode === "auto" ? this.autoPaneHeaders : mode;
  }

  private minimumPaneHeight(): number {
    return this.paneHeadersVisible ? MIN_ROWS : 1;
  }

  /** Set a manual maximum including any visible header, or null for automatic half-height. */
  setHeight(height: number | null, persist = true): void {
    this.preferences.chatHeight = height === null ? null : Math.max(this.minimumPaneHeight(), Math.min(240, Math.trunc(height)));
    this.changed(persist);
  }

  private currentHeight(): number {
    if (this.preferences.layout === "rows" && !this.zoom && this.chat?.viewportHeight) {
      return this.chat.viewportHeight + this.chatHeaderHeight;
    }
    return this.preferences.chatHeight ?? this.automaticHeight;
  }

  /** Enable automatic height, or freeze the current rendered height as a manual limit. */
  setAutomaticHeight(automatic: boolean): void {
    this.setHeight(automatic ? null : this.currentHeight());
  }

  /** Resize the conversation along the selected split axis. */
  resize(direction: number): void {
    if (this.preferences.layout === "columns") {
      this.setWidth((this.preferences.chatWidth ?? this.defaultWidth(this.host?.terminal.columns ?? 0)) + direction * 4);
    } else this.setHeight((this.preferences.chatHeight ?? this.currentHeight()) + direction);
  }

  /** Choose a split layout and return from combined or expanded history. */
  setLayout(layout: Preferences["layout"]): void {
    this.drag = undefined;
    this.preferences.layout = layout;
    this.preferences.mode = "split";
    this.preferences.zoom = null;
    this.changed();
  }

  /** Expand or restore one panel while retaining its requested split arrangement. */
  maximize(pane: Pane): void {
    this.activate(pane);
    this.preferences.mode = "split";
    this.preferences.zoom = this.preferences.zoom === pane ? null : pane;
    this.changed();
  }

  /** Switch split and combined history without losing panel sizes or order. */
  toggle(): void {
    this.drag = undefined;
    this.preferences.mode = this.preferences.mode === "split" ? "combined" : "split";
    this.preferences.zoom = null;
    this.changed();
  }

  /** Exchange left/right or top/bottom while keeping each panel's size. */
  swap(): void {
    this.drag = undefined;
    this.preferences.side = this.preferences.side === "left" ? "right" : "left";
    this.changed();
  }

  /** Cycle keyboard scrolling and search to the other panel. */
  cyclePanel(): void {
    const pane = this.searchPane();
    if (!pane || this.zoom) return;
    this.activate(pane === "chat" ? "activity" : "chat");
  }

  /** Scroll one native pane without moving the other. */
  scroll(pane: Pane, lines: number): void {
    (pane === "chat" ? this.chat : this.activityScroll())?.scrollBy(lines);
    this.host?.requestRender();
  }

  /** The scroll view Activity shows now: the tool stream or the Visual view. */
  private activityScroll(): ScrollView | undefined {
    return this.activityView === "visual" ? this.visual : this.activityView === "bro" ? this.broScroll : this.activity;
  }

  /** The session's visuals: read once per frame while one is laid out, and again between events. */
  private readVisuals(): void {
    const visuals = this.frameVisuals = this.allVisuals();
    queueMicrotask(() => { if (this.frameVisuals === visuals) this.frameVisuals = undefined; });
    this.followVisual(visuals);
  }

  /** Tool-result visuals, plus the session's extra visuals (plan) at the end. */
  private allVisuals(): ContentEntry[] {
    const visuals = this.index?.visuals() ?? [];
    const extras = this.extras?.() ?? [];
    if (!extras.length) return visuals;
    return [...visuals, ...extras.map(extra => ({
      source: extra.source, owner: extra.source, component: extra.source, kind: "tool" as const, spacing: [], compact: false,
      search: () => ({ label: extra.label ?? "Plan", text: "" }), extra,
    }))];
  }

  private visualList(): ContentEntry[] {
    return this.frameVisuals ?? this.allVisuals();
  }

  /** The selected visual, kept inside a list that lost entries, such as after a branch change. */
  private visualPosition(): number {
    return Math.min(this.visualIndex, Math.max(0, this.visualList().length - 1));
  }

  /** What Activity's document asks about the visuals, which it shows as one row each. */
  private visualHost(): VisualHost {
    return {
      shown: () => sourceOf(this.visualList()[this.visualPosition()]),
      number: source => this.visualList().findIndex(entry => sourceOf(entry) === source) + 1,
      open: source => {
        const index = this.visualList().findIndex(entry => sourceOf(entry) === source);
        if (index >= 0) this.showVisual(index);
      },
      extras: () => this.extras?.() ?? [],
    };
  }

  /**
   * Select a visual that arrived since the previous frame; by setting, the Visual view comes up for it. A history
   * read for the first time, or rebuilt around other components, brings nothing up.
   */
  private followVisual(visuals: readonly ContentEntry[]): void {
    // The plan visual is driven by planChanged(), not by arrival: ignore it here so a plan does not mask a new
    // tool visual that arrived before it in the list.
    const tools = visuals.filter(entry => entry.extra === undefined);
    const newest = sourceOf(tools.at(-1));
    const seen = this.visualSeen;
    this.visualSeen = newest;
    if (this.visualIndex > visuals.length - 1) this.visualIndex = Math.max(0, visuals.length - 1);
    if (!this.visualTracked) { this.visualTracked = true; return; }
    if (newest === undefined || newest === seen) return;
    if (seen !== undefined && !visuals.some(entry => sourceOf(entry) === seen)) return;
    const index = visuals.findIndex(entry => sourceOf(entry) === newest);
    this.visualIndex = index < 0 ? visuals.length - 1 : index;
    this.visual?.scrollTo(0, { disableFollow: true });
    if (!this.preferences.visualAutoShow || this.activityView === "visual") return;
    // Leaving Bro detaches its composer, so focus must go back to the editor (or the panel) after the rebuild.
    const wasBro = this.activityView === "bro";
    this.activityView = "visual";
    this.rebuild();
    if (wasBro) this.restoreBroFocus();
    // The stream's search and its highlights are not in the Visual view.
    if (this.search?.pane === "activity") this.closeSearch(false);
  }

  /** Start following new visuals again after Pi rebuilt or replaced the history. */
  resetVisuals(): void {
    this.visualTracked = false;
    this.visualSeen = undefined;
  }

  /**
   * Called after plan content is emitted. Only a real content change, or an explicit show request (/plan show),
   * selects and brings up the plan visual; other emissions just refresh. With visualAutoShow off the stream stays
   * put unless the Visual view is already open.
   */
  planChanged(change: { changed: boolean; focus: boolean } = { changed: true, focus: false }): void {
    this.extraChanged(change);
  }

  private extraChanged(change: { changed: boolean; focus: boolean }): void {
    this.readVisuals();
    const list = this.visualList();
    // History and tool visuals have no extra and come before the extras: only the plan extra counts.
    const index = list.findIndex(entry => entry.extra !== undefined && (entry.extra.kind ?? "plan") === "plan");
    if (index < 0) { this.changed(false); return; } // cleared: readVisuals already clamped the index
    if (!change.changed && !change.focus) { this.changed(false); return; }
    this.visualIndex = index;
    this.visual?.scrollTo(0, { disableFollow: true });
    if (change.focus || this.preferences.visualAutoShow || this.activityView === "visual") {
      if (this.activityView !== "visual") {
        const wasBro = this.activityView === "bro";
        this.activityView = "visual";
        this.activate("activity");
        if (wasBro) this.restoreBroFocus();
        if (this.search?.pane === "activity") this.closeSearch(false);
      }
      this.changed(false);
    } else this.host?.requestRender();
  }

  /**
   * Mount Bro's card, composer and scroll view in Activity and bring the view up. Nothing Bro-related is
   * allocated before this call: the controller and document are created by the command that opens it.
   */
  openBro(host: BroHost): void {
    this.bro = host;
    // A layout that is not attached yet mounts when attach() builds its chrome.
    if (!this.host) { this.activityView = "bro"; return; }
    const target = this.host;
    const previousFocus = target.getFocusedComponent();
    this.mountBro?.(host);
    if (!this.broScroll) return;
    this.updateModels?.();
    this.rebuild();
    if (this.activityView === "bro") {
      this.activate("activity");
      if (this.canFocusBro()) this.focusBroInput();
      target.requestRender();
    } else this.setActivityView("bro");
    // Pi can hand focus back to the main editor right after a slash command; re-assert the Bro composer once the
    // command/UI turn settles, but only while focus is still where it was before Bro opened (never steal a choice).
    void setImmediate().then(() => {
      if (this.host !== target || this.bro !== host || this.activityView !== "bro") return;
      const focused = target.getFocusedComponent();
      if (focused === this.broComposer || focused === this.broInput) return;
      if (focused !== previousFocus) return;
      if (this.canFocusBro()) this.focusBroInput();
    });
  }

  /** Unmount Bro's card, composer and scroll view and leave the view; the caller saves the thread first. */
  closeBro(): void {
    if (this.activityView === "bro") this.setActivityView("thinking");
    else if (this.broInput && (this.host?.getFocusedComponent() === this.broInput ||
      this.host?.getFocusedComponent() === this.broComposer)) this.restoreBroFocus();
    this.broScroll?.setScrollbar("hidden");
    this.bro = undefined;
    this.broScroll = undefined;
    this.broInput = undefined;
    this.broComposer = undefined;
    this.broPane = undefined;
    this.broHeaderPane = undefined;
    this.broStatusBar = undefined;
    this.broFooter = undefined;
    this.broBodySized = false;
    this.broFocus = undefined;
    this.updateModels?.();
    this.rebuild();
    this.host?.requestRender();
  }

  /** Show Activity's tool stream, Visual view or Bro side view. */
  setActivityView(view: "thinking" | "visual" | "bro"): void {
    if (this.activityView === view) return;
    if (view === "bro" && !this.broScroll) return;
    const wasBro = this.activityView === "bro";
    this.activityView = view;
    this.activate("activity");
    if (view === "visual" && this.search?.pane === "activity") this.closeSearch();
    if (view === "bro") {
      if (this.canFocusBro()) this.focusBroInput();
    } else if (wasBro) this.restoreBroFocus();
    this.changed(false);
  }

  toggleActivityView(): void {
    this.setActivityView(this.activityView === "visual" ? "thinking" : "visual");
  }

  /** Whether the split actually paints the Activity pane, where Bro's composer lives. */
  private canFocusBro(): boolean {
    // Pi's own window replaces the panes, and a combined or zoomed chat layout never paints Activity.
    return this.searchPane() === "activity" && !this.piWindow;
  }

  /** Put the keyboard in the Bro composer (or leave it back in the editor). */
  focusBroInput(): void {
    const host = this.host;
    const input = this.broInput;
    if (!host || !input) return;
    const target = this.broComposer ?? input;
    const focused = host.getFocusedComponent();
    // Remember the real previous owner; never capture the composer/Input itself, so restoring cannot strand focus.
    if (focused !== target && focused !== input) this.broFocus = focused;
    host.setFocus(target);
    host.requestRender();
  }

  restoreBroFocus(): void {
    const host = this.host;
    if (!host || !this.broInput) return;
    const target = this.broComposer ?? this.broInput;
    const focused = host.getFocusedComponent();
    if (focused !== target && focused !== this.broInput) return;
    const previous = this.broFocus && this.broFocus !== target && this.broFocus !== this.broInput
      ? this.broFocus : undefined;
    host.setFocus(previous ?? this.getEditor() ?? null);
    host.requestRender();
  }

  /** Draw one of the session's visuals, counting from the first, in the Visual view. */
  showVisual(index: number): void {
    const total = this.visualList().length;
    // With nothing drawn yet, the view itself says so.
    if (!total) { this.setActivityView("visual"); return; }
    this.visualIndex = (index % total + total) % total;
    this.visual?.scrollTo(0, { disableFollow: true });
    this.setActivityView("visual");
    this.changed(false);
  }

  /** Draw the previous or the next visual, around the ends of the list. */
  stepVisual(direction: number): void {
    this.showVisual(this.visualPosition() + direction);
  }

  /** Release owned views and restore the original tree only if still mounted. */
  dispose(): void {
    this.closeSearch(false);
    this.searchShortcut.dispose();
    this.disposeDocuments?.();
    this.disposeDocuments = undefined;
    this.surface?.dispose();
    this.surface = undefined;
    const host = this.host;
    this.activity?.setScrollbar("hidden");
    this.visual?.setScrollbar("hidden");
    this.broScroll?.setScrollbar("hidden");
    this.chat?.setScrollbar("hidden");
    if (host && host.layoutRoot === this.mounted) host.setLayoutRoot(this.original);
    this.host?.requestRender();
    this.host = undefined;
    this.mounted = undefined;
    this.original = undefined;
    this.activity = undefined;
    this.visual = undefined;
    this.bro = undefined;
    this.broScroll = undefined;
    this.broInput = undefined;
    this.broComposer = undefined;
    this.broPane = undefined;
    this.broHeaderPane = undefined;
    this.broStatusBar = undefined;
    this.broFooter = undefined;
    this.broBodySized = false;
    this.broFocus = undefined;
    this.updateModels = undefined;
    this.activityView = "thinking";
    this.chat = undefined;
    this.frameVisuals = undefined;
    this.resetVisuals();
    this.visualIndex = 0;
    this.documents = undefined;
    this.index = undefined;
    this.hoverAct = undefined;
    this.moving = undefined;
    this.piWindow = undefined;
    this.drag = undefined;
    this.rebuild = () => {};
  }
}
