# Changelog

## 0.5.0 - 2026-12-18

The OpenUI drawing engine is now part of this plugin, and the existing charts read better.

### Added

- The OpenUI engine (`pi-openui` 0.5.0, MIT) is embedded under `src/openui`: `render_widget`, `openui_draw`, the OpenUI Lang compiler, all components and the `/openui-*` commands ship with this plugin, so a separate `pi-openui` install is no longer needed. If a separate `pi-openui` package is installed, this plugin detects it and leaves the drawing tools to it instead of conflicting on the same tool names.
- Plan visuals now compile and render with the embedded engine.

### Changed

- **LineChart, AreaChart and RadarChart**: the y axis shows nice ticks (up to five) with one shared number format (`k`/`M` suffixes, trimmed trailing zeros); faint dotted grid lines mark the ticks; crossing series keep the colour of the series with the most dots in a Braille cell instead of the last one drawn; legends wrap when they do not fit.
- **PieChart**: the full disc can grow to 28 columns (from 24), and percentages use the largest-remainder method so they total 100%.
- **BarChart**: horizontal bars use eighth blocks at their ends and right-align their value labels.

## 0.4.0 - 2026-12-15

Bro is an on-demand window inside Activity, opened only when you ask for it.

### Added

- `/bro open` (or `/bro` with no arguments) mounts a bordered Bro card in Activity; `/bro close` closes it and saves the thread. The main editor `/bro` command supports only `open` and `close` (with argument completion); other subcommands notify a hint to use the Bro window instead of opening it or running anything. The card shows a **Bro** title bar with its own model, a fixed **conversation-only** label, running spinner and elapsed seconds, Markdown-rendered answers with **You** / **Bro** labels, a distinct error notice, and a fixed composer with `Enter send · Esc close · ↑↓/PgUp/PgDn scroll · /model /clear /close`.
- Bro is a third Activity view (`thinking` | `visual` | `bro`). The conversation is a private in-process Pi follow-up seeded with recent main-session turns; nothing enters the main conversation. Bro is always conversation-only/read-only: its backend access is always `restricted` and it never edits files or runs commands.
- `/bro close`, `Esc` in the composer and `/close` save the thread into a Pi session entry and release the controller, scroll view, composer and card; `/bro open` restores the thread. `/clear` inside Bro aborts any running request, clears the conversation and continuation, persists an empty thread to the Pi session entry immediately, keeps the Bro window open on the Bro view, focuses the composer, shows the empty-state hint and notifies `Bro cleared`.
- `/model` (or `/model <provider/id>`) in the Bro composer opens a filterable picker over the session's available models or sets one directly and saves the choice to `bro-settings.json`. Bro never inherits the main window's model.
- Vendored Bro core (`src/bro/`): Pi in-process backend, btw prompt, transcript capture and settings parsing; no external CLI backends.

### Changed

- `/plan tools` is now a **Choose Plan mode tools** picker with a clear status legend: `✓` bold/accent = allowed and selected, `○` muted = allowed but optional (Space toggles), `✗` red = blocked in Plan mode (cannot be toggled). Allowed rows are grouped under **Allowed in Plan** first, blocked rows under **Blocked in Plan** with a reason (`edit` / `write` / `update_plan` are read-only, other blocked tools are "Not allowed in Plan mode"). New `r` key restores the recommended defaults; footer shows counts and the default list. Mouse clicks map to the visible rows (section lines, hints and scrolling accounted for). The print/json-mode warning is unchanged.
- Plan mode ships with a preconfigured allowlist: the canonical recommended defaults are `read grep find ls bash powershell render_widget` (`render_widget` only when installed/selectable; `bash` / `powershell` still read-only-filtered). Automatic plan start uses these defaults; the list is seeded once into `defaultPlanTools` (never overwriting an existing list). Blocked by policy: `edit`, `write`, `update_plan`, `plan_mode_question`, any tool outside the active allowlist and mutating shell commands; `plan_mode_complete` stays available as the internal finalization helper.
- Bro is no longer allocated when closed: no controller, document, scroll view, input, header rows or permanent Bro toolbar button exists until `/bro open`. Opening restores only the saved conversation thread; no Bro visuals or extras are registered. The Activity toolbar no longer carries a Bro button.
- Bro answers render as Markdown through pi-tui and `getMarkdownTheme()` instead of raw text, so bold, inline code and list markers display properly.
- Extra visuals are now a list with a label and kind (`plan`), so Activity rows and the Visual browser number plan visuals consistently with tool visuals. Bro no longer registers `Bro` extras or creates `◈ Visual N Bro` rows.
- The Bro composer offers inline slash-command suggestions while typing `/`: `/model`, `/clear`, `/close` filter by prefix, `↑↓` selects, `Tab` completes (keeping `/model <provider/id>` arguments usable), `Enter` runs and `Esc` dismisses the list before a second `Esc` closes Bro. `/bro` registers main-editor argument completion for `open` and `close` only.
- Clicking or focusing the Bro composer now routes keys to the real Input (it previously focused a wrapper without input handling, leaving typing dead), `/bro open` re-asserts composer focus if Pi restores the main editor after the command, and closing Bro restores focus to the main editor.
- Saving `/plan tools` before Plan start now drops a stale session tool override so reopening the picker and the next `/plan start` use the saved defaults instead of an earlier active workflow's selection.
- `/stereo-view view` only accepts `thinking` and `visual`; `/stereo-view view bro` is rejected with a hint to use `/bro open`. The internal Bro view still opens only through `/bro open`.
- Removed the main-editor `/bro btw`, `/bro show`, `/bro model`, `/bro mode` and `/bro clear` subcommands, along with the Bro composer `/mode` and `/show` commands. Bro no longer draws show visuals or registers extras, has no full-permission toggle (`full` in `bro-settings.json` is read harmlessly and ignored), and no longer reads or injects `bro-preferences.md` into its ask prompt.

## 0.3.0 - 2026-12-15

Plan mode is now built in, and its plan is drawn live in the Visual view.

### Added

- `/plan` commands (vendored plan-mode core): research and write a plan without changing files, then review, save or implement it. No separate `@narumitw/pi-plan-mode` install, Plan pane or status widget is needed.
- The plan is one of the Visual view's visuals: it has an `◈ Visual N Plan` row in Activity, its own place in the `‹ n/m ›` browser, and a label that follows its state — draft, ready, saved or implementing. Plan content is pushed to the view as it changes and `/plan show` focuses it again.
- `/plan tools` opens a simple multi-select list (↑↓ move, Space toggle, Enter confirm, Esc cancel). Before starting it saves the default allowlist; during Plan mode it updates the current session's allowlist immediately. Blocked or inactive tools are shown greyed out with the reason.
- `/plan grill` starts a deep grill-me interview; planning questions are plain text in numbered rounds, each with a recommended answer.
- `/plan` keeps its notifications to short lines, and its command completions only list the common ones (`grill`, `show`, `tools`, `exit`); the other subcommands still work when typed.
- Plan mode's default tool allowlist includes `render_widget` when pi-openui is installed: the agent can ask open decisions as interactive **Choice** widgets in the Visual view (pick options, press Send answers, answers return as one message); plain-text numbered questions remain the fallback.

### Changed

- Tool-result visuals and the plan visual now share one pipeline: the Visual view draws the actual widget component for either, with the same auto-show setting and navigation.
- A plan renders as OpenUI tabs and Markdown when [pi-openui](https://pi.dev/packages/pi-openui) is available, and as plain pi-tui Markdown otherwise. The pi-openui import stays optional and dynamic.

## 0.2.3 - 2026-12-14

Documentation sync. No code changes.

### Changed

- Every install path now names one command: `pi install npm:pi-stereo-view-visual`. The pinned-version, git and one-session alternatives are gone from the README and release notes.

## 0.2.2 - 2026-12-14

Documentation sync with the published package. No code changes.

### Fixed

- The 0.2.0 entry said the fork shipped through git only and was absent from the Pi package gallery. 0.2.1 is the first npm release, so 0.2.0 now reads as the fork baseline.

## 0.2.1 - 2026-12-14

First npm release. Published as a lean package: only the runtime sources, the skill, and the docs needed to install and use it.

### Changed

- Install with `pi install npm:pi-stereo-view-visual`. The package carries the `pi-package` keyword, so it is eligible for the Pi package gallery.
- The repository no longer tracks the test suite, fixtures, scripts, CI workflows, or the development guide. They are not part of what npm or git users download.
- Screenshots in the README are linked from the repository instead of being bundled.
- `package.json` no longer declares development dependencies; the runtime needs only Pi itself.

## 0.2.0 - 2026-12-14

First independent release of `pi-stereo-view-visual`, a fork of `pi-stereo-view` 0.1.30 by Alexander Shpuntenko.

### Changed

- Published to npm; install with `pi install npm:pi-stereo-view-visual`.
- The `/stereo-view` command and its shortcuts are the same ones the upstream package registers, so install only one of the two.
- Repository, homepage and issue links point at this fork.
- The upstream logo, screenshots and demo animation are removed; the README uses this fork's own captures.
- `issues/` links in problem reports open this fork's issue tracker.

### Added

- The **Visual view** described below, carried over from the `0.1.30-visual.1` fork build.

## 0.1.30-visual.1 - 2026-12-13

A local fork of 0.1.30 that gives Activity a Visual view for widgets an extension draws with a tool call, such as pi-openui's `render_widget`.

### Added

- **Visual view**: a tool call whose result is a widget, such as pi-openui's `render_widget`, is one row in Activity, `◈ Visual 1 render_widget`, whatever the compact settings say. Its widget is drawn in a Visual view of Activity that gives it the whole panel. Click the row or `[ ◈ ]` in the Activity header to open it; `[ ⋯ ]` returns to the tool stream, which keeps its place. A row under the title, `[ ‹ ] 1/3 [ › ]`, steps through the session's visuals. Mouse events reach the widget in the rows where it is drawn: the panel scrolls one taller than itself, and Shift with the wheel scrolls a wide one sideways. Widgets docked under Activity dock under the view too. Zoom keeps the view; Find and Go to return to the tool stream.
- **New visuals** under Activity tools: `show right away` (default) brings the Visual view up for each visual the agent draws; `stay on tools` keeps the tool stream until you switch.
- `/stereo-view view [thinking|visual]`, `/stereo-view visual <next|prev|n>` and `Ctrl+Alt+V` to switch between the tool stream and the Visual view.
- Ships the `openui-visuals` skill, which reminds the agent to draw charts, diagrams and dashboards with pi-openui's `render_widget` (one widget per reply, signatures first) and that they open in the Visual view. Pi lists it as `/skill:openui-visuals`.
- The scripted UI checks also run on Windows: `vitest.windows.config.ts` starts Pi through Node twins of the shell launchers, because a Windows pseudo-terminal cannot run a shell script.
- `test/openui.integration.test.ts` draws pi-openui's real widgets in the Visual view; `pi-openui` is a development dependency for it.

### Changed

- Tested with Pi 1.10.0 as well as 1.6.0.

## 0.1.30 - 2026-12-04

### Fixed

- Show the text selection in nested panels, including background question forms, on light and dark themes.

## 0.1.29 - 2026-11-25

### Added

- Hide or show the toolbar and pane headers independently in Stereo View settings. The toolbar chevron toggles both pane headers. Use `/stereo-view toolbar` or `/stereo-view headers` to toggle either, or `/stereo-view both` to toggle both.
- Set **Show pane headers** to `auto` under **Layout** to hide the headers when there is less room for history. **Auto header threshold (rows)** defaults to 32 history rows, excluding the toolbar and input area, in both Columns and Rows. Press Enter on the threshold to change it. Pane headers stay on by default unless you choose `auto` or `off`.

## 0.1.28 - 2026-11-24

### Added

- Turn on **Model usage** under **Blocks** to see recorded tokens and USD cost. In Conversation, the summary sits beside the clock and uses Pi’s notation: `↑` input, `↓` output, `R` cache reads and `W` cache writes. It moves above the message when the pane is too narrow or clocks are hidden.
- Turn on **Tool durations** under **Activity tools** to see how long each completed call took, including nested Codemode calls. Tools that report their own model usage show it with **Model usage** enabled.

Both settings are off by default and work with saved session history when it contains the measurements.

## 0.1.27 - 2026-11-23

### Added

- Pi's own pickers, such as the session tree (`/tree` or double Escape), `/resume` and `/model`, now open at full width while the panels are side by side: the view temporarily shows combined history and restores the split when the picker closes. The **Pi pickers in split** setting can instead maximize Activity or keep them inside Activity. Extension dialogs and agent questions stay inside Activity. Thanks to [@okuuva](https://github.com/okuuva) for the idea ([#101](https://github.com/alexshpunt/pi-stereo-view/pull/101)).

### Changed

- Settings say what you see: each name describes what it changes and each value what it shows, such as **Finished tool calls**: `one line` / `full`, **Block clocks**: `shown` / `hidden` and **Color each turn**. Settings are grouped under Blocks, Activity tools, Layout and Turns titles. Saved settings keep working.
- Development and tests run against Pi 1.6.0.

## 0.1.26 - 2026-11-23

### Changed

- Turn backgrounds and hover now tint tool cards, your messages and other cells with their own background by the same amount as the plain background, so a card no longer blends into a hover color close to its own.

## 0.1.25 - 2026-11-23

### Fixed

- Clicking or dragging in split history on Pi-Bolt no longer turns off split view with `this.ownChildren is not a function`. Thanks to [@Unk-now](https://github.com/Unk-now) for the report ([#133](https://github.com/alexshpunt/pi-stereo-view/issues/133)).

## 0.1.24 - 2026-11-22

### Added

- **Turn colors**, **hover highlighting** and **Go to** make it easy to see what the agent did for each request. A turn is a message you or an extension sent plus all the work that followed it. They are on by default with clock colors, block stripes, separators and a gray hover; set **Turns** to `off` in Stereo View settings to hide them.
  - Each turn gets its own color in both panels, shown in any combination of **Clock color**, **Stripe** (a colored `block` or a thin `line`), **Background** and **Separator**, a colored line where each turn begins. Strength settings for clocks, stripes, backgrounds and hover set how strongly each shows, and `←`/`→` step through settings values. Tool cards and messages keep their own backgrounds.
  - **Highlight on hover** highlights the turn under the pointer in both panels, in the turn's own color or one **Hover color** for every turn, picked from presets or typed as `#rrggbb`. It is shown as unavailable inside tmux, zellij and screen, where Pi does not receive pointer movement.
  - **Go to** opens the same moment in the other panel from a block's clock or a `[Go to]` / `[ ⇄ ]` button beside Copy.
  Thanks to [@alejandro5042](https://github.com/alejandro5042) for the idea ([#104](https://github.com/alexshpunt/pi-stereo-view/issues/104)).

## 0.1.23 - 2026-11-21

### Fixed

- Pi-Bolt no longer closes with "Pi's assistant content layout is not supported" after a reply. Pi-Bolt 1.1.6 and later free the parts of finished replies they have drawn; split view now asks Pi-Bolt to restore them before showing the reply. Thanks to [@Unk-now](https://github.com/Unk-now) for the detailed report ([#99](https://github.com/alexshpunt/pi-stereo-view/issues/99)).
- An error in split view no longer closes Pi. Split view turns off, and Pi shows its own history until the next reload.

### Added

- When split view turns off after an error, or cannot start in a Pi version it does not support, a panel above the editor names the problem. **Open issue** opens a GitHub issue form with the error, its stack and the versions filled in; nothing is sent until you submit it. **Copy report** copies the same text, and **Close** hides the panel.

### Changed

- Combined history no longer reads the split's content index on every frame.

## 0.1.22 - 2026-11-21

### Fixed

- Ctrl+G no longer crashes Pi when opening an external editor from split view. Pi returns to the same layout with the edited draft when the editor closes. Thanks to [@okuuva](https://github.com/okuuva) for the fix ([#120](https://github.com/alexshpunt/pi-stereo-view/pull/120)).

## 0.1.21 - 2026-11-19

### Added

- Compact tool rows show how many images a call returned, such as `read (1 image)`, so a collapsed screenshot or image read is not missed. Groups show the total for their calls (#103).

## 0.1.20 - 2026-11-19

### Added

- **Group Activity tools** and **Nested call tree** settings. Compact rows, `read ×3` groups and the nested call tree of tools such as Codemode now turn on and off independently. With only grouping on, a group opens into full cards; with only compact on, every call keeps its own row; with the tree off, a tool keeps its own output panel. Thanks to Oula Kuuva for the idea and the first implementation (#100).

### Changed

- Stream latest tools also works with grouping alone: a new call stays a full card for the collapse delay before it joins its group.
- Saved settings keep their look: grouping follows your saved Compact Activity tools choice until you change it.

## 0.1.19 - 2026-11-19

### Changed

- Split view uses much less CPU while an agent works: the panels are drawn as one full-width block instead of being merged cell by cell, and only history near each panel's viewport is rendered on every frame.
- Split view's per-frame work no longer grows with session length: content classification, tool grouping and timestamp checks reuse their results for history that did not change.

## 0.1.18 - 2026-11-09

### Added

- Stream latest tools: with Compact Activity tools on, new tool calls show in full, then collapse into the compact history after a configurable delay.

### Changed

- The `[Menu]` button is now `[Settings]`.
- New installs start side by side with Conversation on the left and Activity on the right, text buttons, Compact Activity tools and Stream latest tools on. Saved settings are kept.
- Keep the last text button in a panel header one cell away from the right edge.

## 0.1.17 - 2026-11-09

### Changed

- Pi loads the extension faster.

## 0.1.16 - 2026-11-08

### Changed

- Use descriptive labels for text controls and wrap controls onto additional lines in narrow panels.
- Separate the toolbar from history with a full-width line in combined view.

### Fixed

- Close Stereo View settings when clicking outside the menu.
- Keep the panel header background continuous between controls and across wrapped rows.

## 0.1.15 - 2026-11-08

### Added

- Choose icons or text for toolbar, panel, search and copy controls in Stereo View settings. The choice survives restart.

### Changed

- Use consistent spacing between adjacent buttons. In narrow search panels, hide the match counter when needed to keep the query editable.

### Fixed

- Keep timestamps and copy controls on user messages when an extension replaces a message after it is displayed.

## 0.1.14 - 2026-11-07

### Fixed

- Keep split view responsive while an agent streams in long sessions. Frames no longer rebuild call headers, timestamps and every earlier answer for the whole history.

## 0.1.13 - 2026-11-06

### Changed

- Show native inline extension dialogs below Activity history alongside widgets. Keep message editors full width, explicit overlays unchanged and native placement available when the surface does not fit.
- Preserve an inline dialog's keyboard focus when pressing the panel search shortcut.

## 0.1.12 - 2026-11-04

### Changed

- Keep extension widgets at the bottom of Activity while its history scrolls independently. Widgets return to Pi's normal placement when they cannot fit safely.
- Restore the nested Codemode call tree with independent controls and original native result panels, including shared results and saved sessions.

### Fixed

- Keep committed editor batch results visible under their originating nested calls.

## 0.1.11 - 2026-10-29

### Added

- Show nested tool calls in Activity with their arguments, status and native result views. Recorded calls remain visible after reopening a session.

## 0.1.10 - 2026-10-26

### Changed

- Add a one-cell left inset before panel header content while keeping the colored background full width.
- Use `▸` and `▾` for collapsed and expanded compact tool groups and calls. The Activity header keeps its existing `⊟` / `⊞` controls.

## 0.1.9 - 2026-10-26

### Added

- Optional **Compact tools** mode shows tool calls as single-line status, name and argument previews. Full arguments and results remain searchable and copyable.
- Adjacent calls with the same verified tool identity and execution state form a group. Every failed call stays separate.
- Expand groups into individual calls, then open each original tool card independently. Left guides show both nesting levels, and linked output stays with its tool.
- Verified MCP forwarding calls show their original tool names. Unverified and custom tool names remain unchanged.

### Changed

- Show original tool timestamps inline-left, before the status and tool name. Expanded members retain their own start times.
- Inset compact Activity rows by one cell from the panel border.

### Fixed

- Preserve opened cards and explicit group collapse when streaming calls form, split or merge groups.
- Keep native card wrapping, mouse actions and search positions aligned inside nested guides.

## 0.1.8 - 2026-10-25

### Fixed

- Prevent horizontal squashing of the copy icon in VS Code terminals while preserving its monochrome glyph and two-cell click area.

## 0.1.7 - 2026-10-24

### Fixed

- Keep panel zoom and split on/off temporary to the current session. New sessions always show both panels using the saved layout, order and sizes.
- Ignore zoom and split-state values from older settings files without resetting panel sizes or timestamp and copy-button preferences.

## 0.1.6 - 2026-10-24

### Fixed

- Hide clock placeholders and copy buttons for blocks without a known timestamp, including system notices. Their content remains visible without extra control rows.

## 0.1.5 - 2026-10-23

### Added

- Copy individual user messages, assistant replies and thinking blocks as original text/Markdown. Tool copies include their arguments, full saved results and linked late output, even when collapsed or off screen.
- Use `/stereo-view copy` to choose and copy a block from the active panel with the keyboard.
- Hide copy icons and their rows with **Show copy buttons** without disabling keyboard copying. The setting survives restart.

### Changed

- Show timestamps above blocks on the left and dim copy icons below on the right, without reserving a side column beside the text.

## 0.1.4 - 2026-10-20

### Fixed

- Keep the split layout active while Pi-Bolt streams thinking or text. Later replies no longer require a restart to restore the panels; saved panel sizes and layout settings stay intact.
- Hide empty self-rendered tool blocks without leaving blank spacing or timestamps, even when the tool returns images to the model. Normal tool output and visibly rendered images remain visible.

### Changed

- Show late output linked to a tool call directly below that call in Activity, even when other work has happened since. Activity search follows the same grouping; combined history keeps its original order.

## 0.1.3 - 2026-10-19

- Show the saved split layout from the first visible frame, without briefly displaying the normal layout first.
- Keep dialogue and system information, including startup and runtime warnings, errors and status notices, in Conversation. Activity contains thinking, tools and shell execution.
- Use the same content classification for display and search. Related tool output stays with its tool; unrecognized content stays in Conversation.

## 0.1.2

- PgUp/PgDn and Pi's other keyboard scroll keys now move the active panel (marked with `●`) instead of always Activity. Pi's built-in history search follows the active panel too.
- `Ctrl+Alt+Up` or `Ctrl+Alt+Down` switches the active panel; press again to switch back.

## 0.1.1

- Mouse wheel over Conversation or its header no longer scrolls Activity when Conversation is too short to scroll.

## 0.1.0

First release.

- Separate Conversation and Activity while keeping Pi's native message and tool renderers.
- Arrange panels in columns or rows, swap them, resize them, and zoom either panel.
- Search each panel with literal, Boolean and regular-expression queries.
- Show optional timestamps and save layout preferences between sessions.
- Keep the input dock full width and fall back to combined history in small terminals.
## Changed

- Published to npm as `pi-stereo-view-visual`, installable with `pi install npm:pi-stereo-view-visual`.
- The `/stereo-view` command and its shortcuts are the same ones the upstream package registers, so install only one of the two.
- Repository, homepage and issue links point at this fork.
- The upstream logo, screenshots and demo animation are removed; the README uses this fork's own captures.
- `issues/` links in problem reports open this fork's issue tracker.

### Added

- The **Visual view** described below, carried over from the `0.1.30-visual.1` fork build.

