import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { copyToClipboard, getAgentDir, getSettingsListTheme, type ExtensionAPI, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, Box, Container, isKeyRelease, matchesKey, rgbColor, SettingsList, Text, type OverlayHandle, type SettingItem, type TUI, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { SteadySettings } from "./steady-settings.ts";
import { HexInput } from "./hex-input.ts";
import { SettingInput, type SettingInputTheme } from "./setting-input.ts";
import { parseHex } from "./turns.ts";
import { TranscriptLayout, type BroHost } from "./layout.ts";
import { TOOL_START_ENTRY, TranscriptTimestamps } from "./timestamps.ts";
import { HOVER_COLORS, TURN_MIXES, TURN_STRIPES, GO_TO, PI_WINDOWS, defaults, loadPreferences, savePreferences, validAutoPaneHeaderRows, type TurnStripe, type GoTo, type PiWindows, type Preferences } from "./preferences.ts";
import { beforeFirstFrame } from "./startup.ts";
import { observeNativeEditor } from "./native-editor.ts";
import { NestedCalls } from "./nested-calls.ts";
import { ProblemReporter } from "./report.ts";
import planMode, { type PlanContentSnapshot } from "./plan/index.ts";
import { PlanVisualController } from "./plan-visual.ts";
import { BroController, type BroThreadState } from "./bro/controller.ts";
import { BroDocument } from "./bro/view.ts";
import { BroModelPicker, type BroModelChoice } from "./bro/model-picker.ts";
import { completeBroArguments } from "./bro/command.ts";
import { readSettings, writeModel } from "./bro/settings.ts";
import openui from "./openui/pi/extension.ts";

const DELAYS = [1, 2, 3, 5, 10, 30];
/**
 * What a setting's values read as in the settings list, by setting id: what the user sees once it is chosen. The saved
 * file and the code keep the short values. Values without an entry, such as delays, percents and colors, show as they are.
 */
const SHOWN_VALUES: Record<string, Record<string, string>> = {
  timestamps: { on: "shown", off: "hidden" },
  copyButtons: { on: "shown", off: "hidden" },
  buttonStyle: { text: "words" },
  compactTools: { on: "one line", off: "full" },
  groupTools: { on: "merge", off: "separate" },
  nestedTree: { on: "tree", off: "raw output" },
  streamTools: { on: "full", off: "one line" },
  visualAutoShow: { on: "show right away", off: "stay on tools" },
  height: { auto: "grow with messages", manual: "fixed by drag" },
  piWindows: { combined: "full screen", maximize: "maximize Activity", inline: "inside Activity" },
  turnHoverColor: { turn: "turn color" },
  goTo: { clock: "click clock", button: "button" },
};
const shownValue = (id: string, value: string): string => SHOWN_VALUES[id]?.[value] ?? value;
const savedValue = (id: string, shown: string): string =>
  Object.entries(SHOWN_VALUES[id] ?? {}).find(([, label]) => label === shown)?.[0] ?? shown;

/** A separately installed pi-openui registers the same render_widget/openui_draw tools and would conflict with the embedded engine. */
function externalOpenUIInstalled(): boolean {
  const listed = (file: string): string[] => {
    try {
      const data = JSON.parse(readFileSync(file, "utf8"));
      return Array.isArray(data?.packages) ? data.packages.map((p: unknown) => (typeof p === "string" ? p : JSON.stringify(p))) : [];
    } catch {
      return [];
    }
  };
  const packages = [...listed(path.join(getAgentDir(), "settings.json")), ...listed(path.join(process.cwd(), ".pi", "settings.json"))];
  if (packages.some((entry) => entry.includes("pi-openui"))) return true;
  return existsSync(path.join(getAgentDir(), "npm", "node_modules", "pi-openui", "package.json"));
}

/** Split native fullscreen history without changing message content or the input dock. */
export default async function transcript(pi: ExtensionAPI): Promise<void> {
  // The OpenUI engine (render_widget, charts, diagrams, gallery) lives inside this plugin unless a separate
  // pi-openui is installed, which would conflict on the same tool names.
  const embeddedOpenUI = !externalOpenUIInstalled();
  if (embeddedOpenUI) openui(pi);
  let openuiNoticeShown = false;
  let layout: TranscriptLayout | undefined;
  let host: TUI | undefined;
  let timestamps: TranscriptTimestamps | undefined;
  const nested = new NestedCalls();
  const nativeEditor = observeNativeEditor();
  let unsubscribeInput: (() => void) | undefined;
  let writes = Promise.resolve();
  let preferences: Preferences = { ...defaults };
  const file = path.join(getAgentDir(), "transcript.json");
  let preferenceWarning: string | undefined;
  const readPreferences = async (): Promise<void> => {
    try { preferences = await loadPreferences(file); }
    catch (error) {
      preferences = { ...defaults };
      preferenceWarning = "Could not read pi-stereo-view-visual preferences; using defaults: " + String(error);
    }
  };
  await readPreferences();

  let settingsOpen = false;
  const closeSearch = (): void => { layout?.closeSearch(false); };

  // Plan mode is vendored in src/plan. Its single content funnel pushes each revision here; the controller owns a
  // stable visual across the whole session so the browser and Activity row never churn when the plan changes.
  // Live theme accessor shared by the layout and the plan visual, so a runtime theme change restyles both.
  let planUi: ExtensionContext["ui"] | undefined;
  let planTheme: unknown = { fg: (_token: string, text: string) => text, bg: (_token: string, text: string) => text,
    bold: (text: string) => text, colors: {} };
  const currentTheme = (): unknown => planUi?.theme ?? planTheme;
  const planController = new PlanVisualController(currentTheme);
  const planChanged = (change?: { changed: boolean; focus: boolean }): void => { layout?.planChanged(change); host?.requestRender(); };
  planController.onChange(planChanged);
  planMode(pi, { onPlanContent: (snapshot: PlanContentSnapshot): void => { planController.accept(snapshot); } });

  // Bro stays an on-demand Activity view: nothing Bro-related is created until /bro open.
  // The controller owns the side thread; the layout draws its card while open.
  const BRO_THREAD_ENTRY = "pi-stereo-view-visual/bro-thread";
  type BroRuntime = { controller: BroController; document: BroDocument; unsubscribe: () => void; host: BroHost };
  let broRuntime: BroRuntime | undefined;
  let broCtx: ExtensionContext | undefined;

  /** The newest saved thread on the active branch, or undefined before Bro was ever closed there. */
  const readBroState = (ctx: ExtensionContext): BroThreadState | undefined => {
    let state: BroThreadState | undefined;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom" || entry.customType !== BRO_THREAD_ENTRY) continue;
      if (!entry.data || typeof entry.data !== "object") continue;
      state = entry.data as BroThreadState;
    }
    return state;
  };
  /** Save the conversation into a Pi session entry so /bro open restores it later. */
  const saveBroState = (state: BroThreadState): void => {
    try { pi.appendEntry(BRO_THREAD_ENTRY, state); } catch { /* shutdown may reject appends */ }
  };

  /** Close the Bro window, save the thread and release every component the view created. */
  const closeBro = (): void => {
    const runtime = broRuntime;
    if (runtime) saveBroState(runtime.controller.state());
    layout?.closeBro();
    if (runtime) {
      runtime.unsubscribe();
      runtime.controller.dispose();
    }
    broRuntime = undefined;
    host?.requestRender();
  };

  /** Pick Bro's own model from the session's available models; Bro never inherits the main window's model. */
  const pickBroModel = async (ctx: ExtensionContext): Promise<void> => {
    if (!ctx.hasUI) {
      ctx.ui.notify("Use /model <provider/id> outside interactive Pi.", "warning");
      return;
    }
    const choices: BroModelChoice[] = ctx.modelRegistry.getAvailable().map(model => ({
      value: `${model.provider}/${model.id}`,
      label: model.name ?? model.id,
      provider: model.provider,
    }));
    if (!choices.length) {
      ctx.ui.notify("No available models to pick for Bro.", "warning");
      return;
    }
    const current = broRuntime ? broRuntime.controller.model() : (await readSettings()).model;
    const picked = await new Promise<string | undefined>((resolve) => {
      void ctx.ui.custom<string | undefined>((tui, theme, _keys, done) => {
        const picker = new BroModelPicker(choices, current || undefined, {
          title: text => theme.bold(theme.fg("accent", text)),
          hint: text => theme.fg("dim", text),
          muted: text => theme.fg("muted", text),
          selected: text => theme.fg("accent", theme.bold(text)),
        }, (value) => done(value), 12);
        return {
          render: (width: number) => picker.render(width),
          invalidate: () => picker.invalidate(),
          handleInput: (data: string) => { picker.handleInput(data); tui.requestRender(); },
          handleMouse: (event) => picker.handleMouse(event),
        };
      }, { overlay: true, overlayOptions: { width: 76, margin: 1 } }).then(resolve, () => resolve(undefined));
    });
    if (picked) {
      if (broRuntime) await broRuntime.controller.setModel(picked);
      else await writeModel(picked);
      ctx.ui.notify(`Bro model: ${picked}`, "info");
    }
  };

  const setBroModel = async (arg: string, ctx: ExtensionContext): Promise<void> => {
    const value = arg.trim();
    if (!value) { await pickBroModel(ctx); return; }
    const separator = value.indexOf("/");
    const provider = separator > 0 ? value.slice(0, separator) : "";
    const id = separator > 0 ? value.slice(separator + 1) : "";
    if (!provider || !id) {
      ctx.ui.notify("Use /model <provider/id>, or /model to pick from a list.", "warning");
      return;
    }
    if (!ctx.modelRegistry.find(provider, id)) {
      ctx.ui.notify(`Unknown model ${value}. Run /model to pick an available model.`, "warning");
      return;
    }
    // Save through the open Bro controller, or directly to bro-settings.json when closed.
    if (broRuntime) await broRuntime.controller.setModel(value);
    else await writeModel(value);
    ctx.ui.notify(`Bro model: ${value}`, "info");
  };

  /** /clear inside Bro: wipe the thread, save the empty state immediately and keep the window open. */
  const clearBro = (ctx: ExtensionContext): void => {
    const runtime = broRuntime;
    if (!runtime) return;
    runtime.controller.clear();
    saveBroState(runtime.controller.state());
    layout?.setActivityView("bro");
    layout?.focusBroInput();
    ctx.ui.notify("Bro cleared", "info");
  };

  const broSubmit = (input: string): void => {
    const text = input.trim();
    const runtime = broRuntime;
    if (!text || !runtime || !broCtx) return;
    if (text === "/close" || text === "/exit" || text === "/quit") { closeBro(); return; }
    if (text === "/clear") { clearBro(broCtx); return; }
    if (text === "/model") { void pickBroModel(broCtx); return; }
    if (text.startsWith("/model ")) { void setBroModel(text.slice(7), broCtx); return; }
    // Removed commands such as /mode and /show, and any unknown slash command, are no-ops.
    if (text.startsWith("/")) return;
    void runtime.controller.ask(text, broCtx);
  };

  /** Create the Bro controller, document and Activity card on first open, restoring the saved thread. */
  const openBroView = async (ctx: ExtensionContext): Promise<void> => {
    broCtx = ctx;
    if (ctx.mode !== "tui" || !layout) {
      ctx.ui.notify("Bro is available only in interactive Pi.", "warning");
      return;
    }
    if (broRuntime) { layout.openBro(broRuntime.host); return; }
    const saved = readBroState(ctx);
    const controller = new BroController();
    controller.restore({
      turns: saved?.turns ?? [],
      ...(saved?.conversationId ? { conversationId: saved.conversationId } : {}),
    });
    await controller.refreshModel();
    const document = new BroDocument(controller, () => currentTheme() as Theme);
    const unsubscribe = controller.onchange(() => { host?.requestRender(); });
    const broHost: BroHost = {
      document,
      status: () => document.status(),
      submit: broSubmit,
      close: () => closeBro(),
    };
    broRuntime = { controller, document, unsubscribe, host: broHost };
    layout.openBro(broHost);
    host?.requestRender();
  };
  const openSettings = async (ui: ExtensionContext["ui"]): Promise<void> => {
    if (settingsOpen) return;
    settingsOpen = true;
    closeSearch();
    try {
      let overlay: OverlayHandle | undefined;
      await ui.custom<void>((tui, _theme, _keys, done) => {
        // Pi dispatches outside clicks to the underlying layout, not the overlay.
        const viewport = tui as unknown as { dispatchMouseToOverlay?: (event: TuiMouseEvent) => { hit: boolean } };
        const dispatch = viewport.dispatchMouseToOverlay;
        const ownDispatch = Object.hasOwn(viewport, "dispatchMouseToOverlay");
        const dismissOutside = dispatch && function (event: TuiMouseEvent): { hit: boolean } {
          const result = dispatch.call(viewport, event);
          if (!result.hit && event.type === "press" && event.button === "left" && overlay?.isFocused()) {
            done();
            return { hit: true };
          }
          return result;
        };
        if (dismissOutside) viewport.dispatchMouseToOverlay = dismissOutside;
        const hoverAvailable = layout?.hoverAvailable() ?? false;
        const HOVER_LABEL = "  Highlight turn on hover";
        const SETTINGS_BACKGROUND = "customMessageBg";
        const listTheme = getSettingsListTheme();
        const inputTheme: SettingInputTheme = {
          title: text => ui.theme.bold(ui.theme.fg("accent", text)),
          hint: text => ui.theme.fg("dim", text),
          error: text => ui.theme.fg("error", text),
        };
        // A saved mix outside the offered steps stays selectable until another is chosen.
        const mixSetting = (id: "turnClockMix" | "turnStripeMix" | "turnBackgroundMix" | "turnHoverMix", label: string, description: string) => ({
          id, label, description, currentValue: `${preferences[id]}%`,
          values: [...new Set([...TURN_MIXES, preferences[id]])].sort((a, b) => a - b).map(percent => `${percent}%`),
        });
        // A typed hover color joins the presets, so the arrows can step to and from it.
        const hoverColors = (current: string): string[] => ["turn", ...new Set([...HOVER_COLORS, ...(current === "turn" ? [] : [current])])];
        const items: SettingItem[] = [{
          id: "timestamps", label: "Block clocks",
          description: "The clock row above every block. Hiding it keeps the recorded times.",
          currentValue: preferences.showTimestamps ? "on" : "off", values: ["on", "off"],
        }, {
          id: "copyButtons", label: "Copy buttons",
          description: "The Copy button on every block. Keyboard copying works either way.",
          currentValue: preferences.showCopyButtons ? "on" : "off", values: ["on", "off"],
        }, {
          id: "buttonStyle", label: "Button labels",
          description: "Toolbar, panel and copy buttons as icons, such as [ ⌕ ], or as words, such as [Find].",
          currentValue: preferences.buttonStyle, values: ["icons", "text"],
        }, {
          id: "showModelUsage", label: "Model usage",
          description: "Show recorded tokens and cost for model responses and tools that report them.",
          currentValue: preferences.showModelUsage ? "on" : "off", values: ["on", "off"],
        }, {
          id: "compactTools", label: "Finished tool calls",
          description: "One line that opens the full card when clicked, or the full card. Search and copy always use the full text.",
          currentValue: preferences.compactTools ? "on" : "off", values: ["on", "off"],
        }, {
          id: "groupTools", label: "Repeated tool calls",
          description: "Adjacent calls of the same tool merged under one counted line, such as read ×3, or each on its own.",
          currentValue: preferences.groupTools ? "on" : "off", values: ["on", "off"],
        }, {
          id: "nestedTree", label: "Codemode calls",
          description: "The calls a tool such as Codemode makes: a tree under the tool, or the tool's own raw output.",
          currentValue: preferences.nestedTree ? "on" : "off", values: ["on", "off"],
        }, {
          id: "streamTools", label: "Running tool calls",
          description: "A running call shows its full card and folds after the delay below, or shows as one line right away.",
          currentValue: preferences.streamTools ? "on" : "off", values: ["on", "off"],
        }, {
          id: "streamDelay", label: "Fold finished calls after",
          description: "How long a finished call stays full before it folds into one line or its merged group.",
          currentValue: `${preferences.streamDelay}s`, values: [...new Set([...DELAYS, preferences.streamDelay])].sort((a, b) => a - b).map(seconds => `${seconds}s`),
        }, {
          id: "visualAutoShow", label: "New visuals",
          description: "When the agent draws a visual, such as a chart, Activity shows it right away, or stays on the tool stream until you choose Visual.",
          currentValue: preferences.visualAutoShow ? "on" : "off", values: ["on", "off"],
        }, {
          id: "showToolDurations", label: "Tool durations",
          description: "Show the recorded time for each finished call in split history.",
          currentValue: preferences.showToolDurations ? "on" : "off", values: ["on", "off"],
        }, {
          id: "height", label: "Conversation height in rows",
          description: "In the Rows layout, Conversation grows with its messages up to half the history, or keeps the height you dragged.",
          currentValue: preferences.chatHeight === null ? "auto" : "manual", values: ["auto", "manual"],
        }, {
          id: "showToolbar", label: "Show toolbar",
          description: "Show the controls above history. You can always reopen settings with /stereo-view settings.",
          currentValue: preferences.showToolbar ? "on" : "off", values: ["on", "off"],
        }, {
          id: "showPaneHeaders", label: "Show pane headers",
          description: "Auto hides the pane titles and controls when history is short. Ctrl+F still searches without headers.",
          currentValue: preferences.showPaneHeaders === "auto" ? "auto" : preferences.showPaneHeaders ? "on" : "off",
          values: ["on", "off", "auto"],
        }, {
          id: "autoPaneHeaderRows", label: "Auto header threshold (rows)",
          description: "In Auto, show headers at this many history rows, not counting the toolbar or input area. Press Enter to edit.",
          currentValue: String(preferences.autoPaneHeaderRows),
          submenu: (current, done) => new SettingInput(current, inputTheme, {
            title: "Auto header threshold (rows)",
            hint: "Minimum history rows · Enter to keep · Esc to cancel",
            error: "Enter a positive whole number of rows.",
            normalize: input => {
              const value = /^\d+$/.test(input.trim()) ? Number(input) : NaN;
              return validAutoPaneHeaderRows(value) ? String(value) : undefined;
            },
          }, done),
        }, {
          id: "piWindows", label: "Pi pickers in split",
          description: "Pi's own pickers, such as the session tree or the model list, open full screen, in maximized Activity, or inside Activity.",
          currentValue: preferences.piWindows, values: [...PI_WINDOWS],
        }, {
          // Switches the whole group; the settings indented under it keep their values while it is off.
          id: "turns", label: "Color each turn",
          description: "A turn is a message you or an extension send, with all the work that answers it. Off turns off everything below.",
          currentValue: preferences.turns ? "on" : "off", values: ["on", "off"],
        }, {
          id: "turnClock", label: "  Tint clocks",
          description: "Color the background of every block's clock with its turn's color.",
          currentValue: preferences.turnClock ? "on" : "off", values: ["on", "off"],
        }, {
          ...mixSetting("turnClockMix", "  Clock tint strength", "How strongly the turn's color shows behind the clock: the percent of the color mixed into the background."),
        }, {
          id: "turnStripe", label: "  Left stripe",
          description: "Mark every block of a turn on the left: a colored cell (block), a thin colored line, or nothing.",
          currentValue: preferences.turnStripe, values: [...TURN_STRIPES],
        }, {
          ...mixSetting("turnStripeMix", "  Stripe strength", "How strongly the turn's color shows in stripes and in lines between turns: 100% is the full color."),
        }, {
          id: "turnBackground", label: "  Tint blocks",
          description: "Tint the background of every block of a turn. Tool cards and messages shift by the same amount.",
          currentValue: preferences.turnBackground ? "on" : "off", values: ["on", "off"],
        }, {
          ...mixSetting("turnBackgroundMix", "  Block tint strength", "How strongly the turn's color tints the background of its blocks."),
        }, {
          id: "turnSeparator", label: "  Line between turns",
          description: "Draw a line in the turn's color in both panels where each new turn begins.",
          currentValue: preferences.turnSeparator ? "on" : "off", values: ["on", "off"],
        }, {
          id: "turnHover", label: HOVER_LABEL,
          description: hoverAvailable ? "While the pointer is over any block, highlight its whole turn in both panels."
            : "Unavailable: the terminal does not report pointer motion, such as inside tmux, zellij or screen.",
          currentValue: hoverAvailable ? (preferences.turnHover ? "on" : "off") : "unavailable",
          values: hoverAvailable ? ["on", "off"] : ["unavailable"],
        }, {
          ...mixSetting("turnHoverMix", "  Hover strength", "How strongly the hover color tints every block of the turn under the pointer."),
        }, {
          id: "turnHoverColor", label: "  Hover color",
          description: "Each turn in its own color, or every turn in one #rrggbb color. ←/→ pick a preset; Enter types any color.",
          currentValue: preferences.turnHoverColor, values: hoverColors(preferences.turnHoverColor),
          submenu: (current, done) => new HexInput(current, inputTheme, done),
        }, {
          id: "goTo", label: "  Jump to other panel",
          description: "Open the same point of history in the other panel by clicking a block's clock, a Go to button, both or neither.",
          currentValue: preferences.goTo, values: [...GO_TO],
        }];
        for (const item of items) {
          item.currentValue = shownValue(item.id, item.currentValue);
          item.values = item.values?.map(value => shownValue(item.id, value));
        }
        // Each group's title shows above its first setting.
        const groups = new Map([["timestamps", "Blocks"], ["compactTools", "Activity tools"], ["height", "Layout"], ["turns", "Turns"]]);
        const visibleSettings = items.length;
        const apply = (id: string, shown: string): void => {
          const value = savedValue(id, shown);
          if (id === "turns" || id === "turnClock" || id === "turnBackground" || id === "turnSeparator") layout?.setTurnMark(id, value === "on");
          else if (id === "turnStripe") layout?.setTurnMark("turnStripe", value as TurnStripe);
          else if (id === "turnClockMix" || id === "turnStripeMix" || id === "turnBackgroundMix" || id === "turnHoverMix") {
            layout?.setTurnMark(id, Number.parseInt(value, 10));
          } else if (id === "turnHoverColor") {
            layout?.setTurnMark(id, value);
            const item = items.find(entry => entry.id === id);
            if (item) item.values = hoverColors(value).map(entry => shownValue(id, entry));
          }
          else if (id === "turnHover") { if (value !== "unavailable") layout?.setTurnHover(value === "on"); }
          else if (id === "goTo") layout?.setGoTo(value as GoTo);
          else if (id === "piWindows") layout?.setPiWindows(value as PiWindows);
          else if (id === "timestamps") layout?.setTimestamps(value === "on");
          else if (id === "copyButtons") layout?.setCopyButtons(value === "on");
          else if (id === "showToolDurations" || id === "showModelUsage") layout?.setMetric(id, value === "on");
          else if (id === "buttonStyle") layout?.setButtonStyle(value === "text" ? "text" : "icons");
          else if (id === "compactTools") layout?.setCompactTools(value === "on");
          else if (id === "groupTools") layout?.setGroupTools(value === "on");
          else if (id === "nestedTree") layout?.setNestedTree(value === "on");
          else if (id === "streamTools") layout?.setStreamTools(value === "on");
          else if (id === "streamDelay") layout?.setStreamDelay(Number.parseInt(value, 10));
          else if (id === "visualAutoShow") layout?.setVisualAutoShow(value === "on");
          else if (id === "height") layout?.setAutomaticHeight(value === "auto");
          else if (id === "showToolbar") layout?.setChrome({ showToolbar: value === "on" });
          else if (id === "showPaneHeaders") layout?.setChrome({ showPaneHeaders: value === "auto" ? value : value === "on" });
          else if (id === "autoPaneHeaderRows") layout?.setChrome({ autoPaneHeaderRows: Number(value) });
          tui.requestRender();
        };
        const list = new SettingsList(items, visibleSettings, {
          ...listTheme,
          label: (text, selected) => {
            const label = text.trim();
            // Turn settings look disabled while turns are off, and so does an unavailable setting; both stay listed
            // so their explanations can be read. Only turn settings are indented.
            if (text.startsWith("  ") && !preferences.turns) return ui.theme.fg("dim", text);
            if (!hoverAvailable && label === HOVER_LABEL.trim()) return ui.theme.fg("dim", text);
            return listTheme.label(text, selected);
          },
          value: (text, selected) => {
            if (text === "unavailable") return ui.theme.fg("dim", text);
            // A hover color shows a swatch of itself.
            const color = parseHex(text);
            if (!color) return listTheme.value(text, selected);
            // The swatch's own background ends at the swatch; the panel's background resumes after it, with no reset
            // that would end the panel's background for the rest of the row.
            return backgroundAnsi(rgbColor(color.r, color.g, color.b), ui.theme.getColorMode()) + "  " +
              ui.theme.getBgAnsi(SETTINGS_BACKGROUND) + " " + listTheme.value(text, selected);
          },
        }, apply, () => done());
        const steady = new SteadySettings(list, items, visibleSettings, apply,
          { titles: groups, style: text => ui.theme.bold(ui.theme.fg("accent", text)) });
        const content = new Container();
        content.addChild({
          render: () => [ui.theme.fg("accent", ui.theme.bold("pi-stereo-view-visual settings")), ""],
          invalidate() {},
        });
        content.addChild(steady);
        const box = new Box(1, 1, text => ui.theme.bg(SETTINGS_BACKGROUND, text));
        box.addChild(content);
        return {
          render: (width: number) => box.render(width),
          invalidate: () => box.invalidate(),
          handleMouse: (event) => box.handleMouse(event),
          dispose: () => {
            if (viewport.dispatchMouseToOverlay === dismissOutside) {
              if (ownDispatch) viewport.dispatchMouseToOverlay = dispatch;
              else delete viewport.dispatchMouseToOverlay;
            }
          },
          handleInput: (data: string) => {
            steady.handleInput(data);
            tui.requestRender();
          },
        };
      }, { overlay: true, overlayOptions: { width: 60, margin: 1 }, onHandle: handle => { overlay = handle; } });
    } finally {
      settingsOpen = false;
    }
    await writes;
  };

  const ensureLayout = (): void => {
    if (host) layout?.attach(host);
  };
  const persist = (ui: ExtensionContext["ui"]): void => {
    const snapshot = { ...preferences };
    writes = writes.then(() => savePreferences(file, snapshot)).catch(error => {
      ui.notify("Could not save pi-stereo-view-visual preferences: " + String(error), "error");
    });
  };

  const createLayout = (tui: TUI, ui: ExtensionContext["ui"], session: ExtensionContext["sessionManager"]): void => {
    host = tui;
    planUi = ui;
    timestamps = new TranscriptTimestamps(session);
    nested.restore(session.getBranch());
    const problems = new ProblemReporter(ui, copyToClipboard);
    layout = new TranscriptLayout(preferences, () => ui.theme,
      message => ui.notify(message, "warning"), () => persist(ui), timestamps,
      () => { void openSettings(ui).catch(error => ui.notify(String(error), "error")); }, text => {
        if (text === undefined) {
          ui.notify("This block is no longer in the current history.", "warning");
          return;
        }
        if (!text) {
          ui.notify("This block has no text to copy.", "info");
          return;
        }
        void copyToClipboard(text).then(() => ui.notify("Block sent to clipboard.", "info"),
          error => ui.notify("Could not copy block: " + String(error), "error"));
      }, () => pi.getAllTools(), nested, () => nativeEditor.get(tui), problem => problems.show(problem),
      () => {
        const plan = planController.extra();
        return plan ? [plan] : [];
      });
    try {
      ensureLayout();
      planChanged({ changed: false, focus: false });
      // A layout rebuilt while Bro is open mounts the existing window again; it never creates one.
      if (broRuntime) layout.openBro(broRuntime.host);
    }
    catch (error) {
      layout.dispose();
      layout = undefined;
      host = undefined;
      timestamps = undefined;
      throw error;
    }
  };
  let earlySession: string | undefined;
  const releaseStartup = beforeFirstFrame((tui, ui, session) => {
    earlySession = session.getSessionId();
    createLayout(tui, ui, session);
    planUi = ui;
    const mounted = layout;
    return () => { mounted?.dispose(); };
  });

  pi.on("session_start", async (event, ctx) => {
    broCtx = ctx;
    // A window that survived a session start only refreshes its saved model; opening it never happens here.
    if (broRuntime) void broRuntime.controller.refreshModel();
    releaseStartup();
    if (ctx.mode !== "tui") return;
    if (!embeddedOpenUI && !openuiNoticeShown) {
      openuiNoticeShown = true;
      ctx.ui.notify("pi-openui is installed separately, so pi-stereo-view-visual uses it instead of its embedded engine. Remove the separate pi-openui package to use the embedded one.", "info");
    }
    const early = event.reason === "startup" && earlySession === ctx.sessionManager.getSessionId() && layout !== undefined;
    earlySession = undefined;
    if (!early) {
      closeSearch();
      layout?.dispose();
      unsubscribeInput?.();
      await readPreferences();
    }
    if (preferenceWarning) {
      ctx.ui.notify(preferenceWarning, "warning");
      preferenceWarning = undefined;
    }
    let finish: () => void = () => {};
    await ctx.ui.custom<void>((tui, _theme, _keys, done) => {
      if (early) host = tui;
      else { createLayout(tui, ctx.ui, ctx.sessionManager); planUi = ctx.ui; }
      finish = done;
      ensureLayout();
      if (!early) planChanged({ changed: false, focus: false });
      // Pi starts its terminal before session_start, also after an early layout mount.
      layout?.markTerminalStarted();
      return new Text("", 0, 0);
    }, {
      overlay: true,
      overlayOptions: { visible: () => false, nonCapturing: true },
      onHandle: () => finish(),
    });
    unsubscribeInput = ctx.ui.onTerminalInput(data => {
      ensureLayout();
      const pane = layout?.searchPane();
      if (pane && !settingsOpen && matchesKey(data, "ctrl+f")) {
        if (isKeyRelease(data) || layout?.openSearch(pane)) return { consume: true };
      }
      return undefined;
    });
  });
  pi.on("message_start", event => {
    timestamps?.observe(event.message);
    layout?.refreshSearch();
  });
  pi.on("message_update", event => {
    timestamps?.observe(event.message);
    layout?.refreshSearch();
    ensureLayout();
  });
  pi.on("message_end", event => {
    if (nested.absorb(event.message)) host?.requestRender();
    timestamps?.observe(event.message, true);
    layout?.refreshSearch();
  });
  pi.on("tool_execution_update", () => {
    layout?.refreshSearch();
  });
  pi.on("tool_execution_end", event => {
    nested.end(event);
    layout?.refreshSearch();
    host?.requestRender();
  });
  pi.on("tool_execution_start", event => {
    if (event.parentToolCallId) {
      nested.start(event);
      layout?.refreshSearch();
      host?.requestRender();
      return;
    }
    if (!timestamps) return;
    pi.appendEntry(TOOL_START_ENTRY, { toolCallId: event.toolCallId, time: Date.now() });
    host?.requestRender();
  });
  pi.on("session_tree", (_event, ctx) => { closeSearch(); nested.restore(ctx.sessionManager.getBranch()); timestamps?.reset(); layout?.resetVisuals(); planChanged({ changed: true, focus: false }); });
  pi.on("session_compact", (_event, ctx) => { closeSearch(); nested.restore(ctx.sessionManager.getBranch()); timestamps?.reset(); layout?.resetVisuals(); planChanged({ changed: true, focus: false }); });
  pi.on("session_shutdown", async () => {
    releaseStartup();
    if (broRuntime) {
      saveBroState(broRuntime.controller.state());
      broRuntime.unsubscribe();
      broRuntime.controller.dispose();
      broRuntime = undefined;
    }
    broCtx = undefined;
    nativeEditor.dispose();
    closeSearch();
    unsubscribeInput?.();
    unsubscribeInput = undefined;
    layout?.dispose();
    layout = undefined;
    timestamps = undefined;
    host = undefined;
    await writes;
  });

  const toggle = (): void => {
    layout?.toggle();
    ensureLayout();
  };
  pi.registerCommand("stereo-view", {
    description: "History: copy, settings, toolbar, headers, both, toggle, swap, layout <columns|rows>, zoom <chat|activity>, view <thinking|visual>, visual <next|prev|n>, width, height, scroll",
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui" || !layout) {
        ctx.ui.notify("pi-stereo-view-visual layout is available only in interactive Pi.", "warning");
        return;
      }
      const [action = "toggle", target, amount] = args.trim().split(/\s+/);
      if (action === "toggle" || action === "") toggle();
      else if (action === "settings") await openSettings(ctx.ui);
      else if (action === "toolbar") layout.setChrome({ showToolbar: !preferences.showToolbar });
      else if (action === "headers") layout.togglePaneHeaders();
      else if (action === "both") layout.toggleChrome();
      else if (action === "copy") {
        const blocks = layout.copyBlocks();
        if (!blocks.length) {
          ctx.ui.notify("No blocks to copy in the active split panel.", "info");
          return;
        }
        closeSearch();
        const choice = await ctx.ui.select("Copy a block from the active panel", blocks.map(block => block.label));
        blocks.find(block => block.label === choice)?.copy();
      } else if (action === "help") {
        ctx.ui.notify("pi-stereo-view-visual: choose icon or text buttons in /stereo-view settings. Buttons: ▣/Combine combines history, ◫/Split separates it, ▤/Rows and ▥/Columns change layout, ↕/↔/Swap exchanges panels, ↗/Maximize and ↙/Restore change panel size, ⌕/Find searches, ⊟/Compact tools and ⊞/Full tools toggle compact tools, ≡/Settings opens settings, ⌃/⌄ hides or restores pane headers, ⧉/Copy copies a block, ⇄/Go to or a click on a block's clock opens the same point in the other panel. /stereo-view copy chooses a block with the keyboard. Ctrl+F searches and PgUp/PgDn scroll the active panel; Ctrl+Alt+Up/Down switches it. Drag the ═ or ║ divider to resize. Use /stereo-view toolbar or /stereo-view headers to toggle either set of controls, or /stereo-view both to toggle both. ◈/Visual shows the visual an extension drew, such as a chart, in place of Activity's tool stream, and ⋯/Thinking returns to it; ‹ and › under the title move between visuals. /stereo-view view <thinking|visual> switches and Ctrl+Alt+V toggles; /stereo-view visual <next|prev|n> picks one. The plan your agent writes with /plan is one of the visuals, live as it is drafted; /plan show focuses it. /bro (or /bro open) opens a Bro window in Activity on demand (nothing Bro-related is loaded until then); /bro close (or Esc) closes it and saves the thread for /bro open. Inside the Bro window, ask in the composer and use /model, /clear or /close; Bro is always conversation-only.", "info");
      } else if (action === "swap") layout.swap();
      else if (action === "width" && /^\d+$/.test(target ?? "")) layout.setWidth(Number(target));
      else if (action === "height" && target === "auto") layout.setHeight(null);
      else if (action === "height" && /^\d+$/.test(target ?? "")) layout.setHeight(Number(target));
      else if (action === "layout" && (target === "columns" || target === "rows")) layout.setLayout(target);
      else if (action === "zoom" && (target === "chat" || target === "activity")) layout.maximize(target);
      else if (action === "view" && (target === undefined || target === "thinking" || target === "visual")) {
        if (target === undefined) layout.toggleActivityView();
        else if (target === "thinking" || target === "visual") layout.setActivityView(target);
      } else if (action === "view" && target === "bro") {
        // The Bro view opens only through /bro open; /stereo-view view never creates or selects it.
        ctx.ui.notify("Bro opens with /bro open.", "info");
        return;
      } else if (action === "visual" && (target === "next" || target === "prev" || /^\d+$/.test(target ?? ""))) {
        if (target === "next") layout.stepVisual(1);
        else if (target === "prev") layout.stepVisual(-1);
        else layout.showVisual(Number(target) - 1);
      } else if (action === "scroll" && (target === "chat" || target === "activity") && /^-?\d+$/.test(amount ?? "")) {
        layout.scroll(target, Number(amount));
      } else {
        ctx.ui.notify("Use /stereo-view [copy|help|settings|toolbar|headers|both|toggle|swap|layout <columns|rows>|zoom <chat|activity>|view <thinking|visual>|visual <next|prev|n>|width <columns>|height <rows|auto>|scroll <chat|activity> <lines>]", "warning");
        return;
      }
      ensureLayout();
      await writes;
    },
  });
  pi.registerCommand("bro", {
    description: "Bro view: /bro (or /bro open) opens · /bro close closes and saves",
    getArgumentCompletions: (argumentPrefix: string) => completeBroArguments(argumentPrefix),
    handler: async (args, ctx) => {
      const text = args.trim();
      const command = text.toLowerCase();
      if (command === "close") {
        const open = broRuntime !== undefined;
        closeBro();
        ctx.ui.notify(open ? "Bro closed. /bro open restores the thread." : "Bro is already closed. Use /bro open to open it.", "info");
        return;
      }
      if (command === "" || command === "open") {
        await openBroView(ctx);
        return;
      }
      ctx.ui.notify("Main editor only has /bro open and /bro close. Use /model /clear /close inside the Bro window.", "info");
    },
  });
  pi.registerShortcut("ctrl+alt+t", { description: "Toggle split history", handler: async () => toggle() });
  pi.registerShortcut("ctrl+alt+s", { description: "Swap stereo-view panels", handler: async () => layout?.swap() });
  pi.registerShortcut("ctrl+alt+v", { description: "Switch Activity between the tool stream and its visuals", handler: async () => layout?.toggleActivityView() });
  for (const key of ["ctrl+alt+up", "ctrl+alt+down"] as const) {
    pi.registerShortcut(key, { description: "Move keyboard scrolling to the other stereo-view panel", handler: async () => {
      layout?.cyclePanel();
    } });
  }
  pi.registerShortcut("ctrl+alt+left", { description: "Shrink conversation along the split axis", handler: async () => {
    layout?.resize(-1);
  } });
  pi.registerShortcut("ctrl+alt+right", { description: "Grow conversation along the split axis", handler: async () => {
    layout?.resize(1);
  } });
}
