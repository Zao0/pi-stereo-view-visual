<h1 align="center">pi-stereo-view-visual</h1>

<p align="center"><b>When words stop being enough, let the agent draw.</b></p>

<p align="center">
  <a href="https://github.com/Zao0/pi-stereo-view-visual/actions/workflows/ci.yml"><img src="https://github.com/Zao0/pi-stereo-view-visual/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

---

Some things are miserable to read as prose. A deployment pipeline with two loops. A schema with six relations. A comparison across twelve services. You can write all of that in Markdown, and you will still scroll back three times to reconstruct it in your head.

This is a Pi extension for those moments. It splits the terminal into two panels — **Conversation** where you and the agent talk, **Activity** where the work happens — and then gives [pi-openui](https://pi.dev/packages/pi-openui) widgets the entire Activity panel to themselves. Ask for a flowchart instead of a paragraph. Ask for a schema instead of a table. The agent draws it, big enough to actually read, and keeps talking to you on the left while you look at it on the right.

Text is still the default, and it should be. This is what you reach for when text is not working.

![A pi-openui visual taking the whole Activity panel](https://raw.githubusercontent.com/Zao0/pi-stereo-view-visual/main/assets/visual-showcase.png)

## Why two panels

A single scrolling history mixes two different things: what you and the agent said, and what the agent *did*. One is a conversation you want to read; the other is a log you occasionally want to audit. Interleaved, both get worse — your answers drift up the screen, pushed away by tool output you did not ask to see.

| Panel | Holds |
| --- | --- |
| **Conversation** | Your messages, the model's replies, its thinking, notices, warnings and errors. |
| **Activity** | Tool calls, results, shell output, linked late output — and visuals. |

Each panel scrolls on its own. Conversation reads like a chat and stays where you left it. Activity reads like a work log you can fold down to one line per call and expand only when something looks wrong.

## The Visual view

This is what this fork adds.

A tool call that returns an interactive widget — pi-openui's `render_widget` — becomes one row in Activity, `◈ Visual 1 render_widget`, regardless of your compact settings. Open it and the widget takes the whole panel.

![A flowchart drawn in the Visual view](https://raw.githubusercontent.com/Zao0/pi-stereo-view-visual/main/assets/visual-flowchart.png)

Click the row, or `[ ◈ ]` in the Activity header, to open the view. `[ ⋯ ]` returns to the tool stream, which keeps its place. `[ ‹ ] 1/3 [ › ]` steps through every visual in the session — a session can make several, and you can flip between them the way you flip between tabs.

### Nothing is lost from pi-openui

The widget is not a screenshot and not a downsample. It is the real component, drawn at full size with the panel's full width and height, and it stays live:

- **Every component.** Graphs and DAGs, sequence diagrams, ER schemas, maps, radar, pie, area, line and bar charts, tables, and full Markdown — headings, lists, quotes, tables and fenced code — all render exactly as pi-openui draws them.
- **Mouse works directly.** Clicks reach the widget in the rows where it is drawn, and a tab or a node responds to them. A widget taller than the panel is scrolled by the panel; a wider one pans sideways with `Shift` and the wheel.
- **Keyboard, when you want it.** pi-openui's key hints dock under the view. Press `Tab` to give the keyboard to the widget — then `arrows` move, `Enter` activates, `Esc` leaves — or run `/openui-focus` to bind it to the newest visual.
- **State survives.** pi-openui keeps a visual's state outside the component, keyed by call id, so the view redraws it correctly after a theme change, an expansion toggle or a reopened session.

![A flowchart with a feedback loop, in the Visual view](https://raw.githubusercontent.com/Zao0/pi-stereo-view-visual/main/assets/visual-flowchart.png)

### A way of thinking, not just a picture

The point is not decoration. A flowchart with a loop shows you the loop — the failure path back from testing into implementation, the rejection path back from review. You see it in one glance and you argue with the structure instead of decoding a description of it.

![Markdown with headings, lists, a table and code](https://raw.githubusercontent.com/Zao0/pi-stereo-view-visual/main/assets/visual-markdown.png)

Rich text earns its place the same way: a comparison table is scanned, not read. When an answer is a wall of prose that should have been a table, the visual is the correction.

![Charts, schemas, tables and a map in one visual](https://raw.githubusercontent.com/Zao0/pi-stereo-view-visual/main/assets/visual-showcase.png)

### When it opens by itself

By default each new visual comes up as the agent draws it, so you watch the answer take shape instead of finding it later. Turn **New visuals** off in `/stereo-view settings` and Activity stays on the tool stream until you ask for the visual. A reopened session starts in the tool stream.

Combined history still shows the widget where Pi puts it. Visuals that are not a tool result, such as `/openui-gallery` samples, stay in Conversation.

### The skill that makes it happen

The package ships `openui-visuals`, a skill that tells the agent to draw with `render_widget` — one widget per reply, reference first — and that the result opens in the Visual view. Pi lists it as `/skill:openui-visuals`, and the agent also loads it on its own when you ask for a chart, a diagram or a schema.

## Plan mode, built in

Plan mode is part of this extension now — there is no separate `@narumitw/pi-plan-mode` package to install, and no Plan pane or status widget competing for screen space. Run `/plan` to have the agent research and write a plan without changing files; the plan appears live in the **Visual view** as it is drafted, then updates through Ready, saved and implementing. `/plan show` brings the current plan back into view at any time.

The plan is one more visual in the same `‹ n/m ›` browser and gets its own `◈ Visual N Plan` row in Activity, so it sits alongside charts and diagrams drawn by tools. With [pi-openui](https://pi.dev/packages/pi-openui) the plan's `##` sections become tabs; without it, the plan still renders as Markdown. There is no new setting to turn on: **New visuals** controls the plan view the same way it controls any other visual.

While planning, the agent interviews you grill-me style: it asks the open decisions in numbered rounds, each question with a recommended answer and a reason, and only moves on when the current round is settled. When [pi-openui](https://pi.dev/packages/pi-openui) is installed, the agent can ask those questions as interactive **Choice** widgets in the Visual view — you pick options and press **Send answers**, and the answers come back as one message; plain-text numbered questions remain the fallback. `render_widget` is bound into Plan mode's default tool allowlist for this, and can be unticked in `/plan tools`. `/plan grill` starts the deep interview directly (and can be re-run mid-plan to keep grilling). A draft that has not written anything yet, or cannot be read, shows its status in the Visual view instead of an empty panel.
Plan mode's own prompt already explains the workflow, so no extra skill is needed; the package only ships `openui-visuals`.

## Bro side view

Bro is an on-demand third Activity view next to the tool stream and the Visual view. Nothing Bro-related is loaded when it is closed: no controller, scroll view, composer or toolbar button exists until you open it.

- `/bro open` (or `/bro` with no arguments) opens the Bro window in Activity; `/bro close` closes it and saves the thread for `/bro open`. The main editor `/bro` command only supports `open` and `close`: other subcommands (`btw`, `show`, `model`, `mode`, `clear`) are rejected with a hint to use the Bro window. The window draws as a bordered card inside Activity: a **Bro** title bar with its own model, a fixed **conversation-only** label and a running clock, answers rendered as Markdown with **You** / **Bro** labels, and the composer fixed at the bottom. `Enter` sends, and the question goes to a private in-process Pi session seeded with recent main-session turns, never the main conversation.
- Bro is always conversation-only/read-only: it never gets workspace permission, never edits files or runs commands, and there is no `/mode` toggle. Its backend access is always the restricted conversation mode.
- `/bro close`, `Esc` in the composer or `/close` typed in it save the conversation into a Pi session entry and release the controller, scroll view, composer and card. `/bro open` restores the thread. `/clear` inside the composer aborts any running question, clears the conversation and continuation, saves an empty thread immediately (so reopening or restarting does not restore old turns), keeps the Bro window open on the Bro view, returns focus to the composer, shows the empty-state hint and notifies **Bro cleared**.
- `/model` opens a filterable model list (type to filter, ↑↓ move, Enter pick, Esc cancel) and `/model <provider/id>` sets one directly. Bro does **not** inherit the main window's model — its model comes only from `bro-settings.json` and starts empty until you pick one.
- The composer also accepts `/clear` and `/close`; typing `/` shows an inline suggestion list above the composer (`/model`, `/clear`, `/close`), further typing filters it, `↑↓` selects, `Tab` completes, `Enter` runs the highlighted command and `Esc` dismisses the list before a second `Esc` closes Bro. In the main editor, `/bro ` completes `open` and `close`. `↑↓`/`PgUp`/`PgDn` and the mouse wheel scroll the transcript while the composer and hints stay put.
- There is no `/show` command and Bro adds no `◈ Visual N Bro` entries to the Visual view; visuals come from tools and plan mode as before. `/stereo-view view` only switches between `thinking` and `visual`; `/stereo-view view bro` is rejected with a hint to use `/bro open`.
- Config reuses pi-bro's `bro-settings.json` in `~/.pi/agent`; only the built-in Pi backend is wired (no external CLI backends). `bro-preferences.md` is no longer read or injected into Bro answers, and a legacy `full` flag in `bro-settings.json` is ignored.

`/plan tools` opens the **Choose Plan mode tools** picker. Rows use three status symbols: `✓` bold/accent for an allowed, selected tool, `○` muted for an allowed tool you can toggle with Space, and `✗` red for a tool Plan mode blocks. Allowed tools appear first under **Allowed in Plan**; blocked tools are listed under **Blocked in Plan** with the reason and cannot be toggled. Keys: `↑↓/j/k` move · `Space` toggle · `Enter` save/apply · `r` restore defaults · `Esc` cancel. Before starting Plan mode the picker saves the selection as the default allowlist; while Plan mode is active it updates the current session's allowlist immediately. Print/JSON mode shows a warning instead.

Plan mode comes preconfigured — no need to open `/plan tools` each time. The recommended default allowlist is `read grep find ls bash powershell render_widget` (`render_widget` only when installed/selectable, for interactive Choice questions in the Visual view). On first use the defaults are seeded into `defaultPlanTools` in `~/.pi/agent/pi-plan-mode.json` without overwriting an existing list.

- **Ready by default:** `read`, `grep`, `find`, `ls`, `bash` (read-only subcommands only), `powershell` (read-only commands only), `render_widget` (Plan visuals / Choice), plus the internal `plan_mode_complete` helper.
- **Blocked in Plan mode:** `edit`, `write`, `update_plan` (planning is read-only, no progress tracking); `plan_mode_question` (structured questionnaires are unavailable — clarifying questions are plain text); any tool not in the active allowlist; and mutating shell/PowerShell commands.

## Install

```sh
pi install npm:pi-stereo-view-visual
```

Split history needs Pi's **fullscreen** TUI mode. Set it in `/settings`, or start Pi with:

```sh
pi --tui-mode fullscreen
```

The OpenUI drawing engine (charts, diagrams, tables, tabs and the `/openui-*` commands) is built in, so no separate [pi-openui](https://pi.dev/packages/pi-openui) package is needed. If you already installed `pi-openui` separately, remove it so this plugin's embedded engine can take over. Requires Node.js 22.19 or newer.

## Everyday use

Click the toolbar, or the buttons in each panel's header. Buttons show text by default; switch to icons in `/stereo-view settings` under **Button labels**.

| Button | Action |
| --- | --- |
| `[Combine]` / `[Split]` | Turn the split off and back to combined history. |
| `[Rows]` / `[Columns]` | Change the arrangement. |
| `[Swap]` | Exchange the two panels. |
| `[Maximize]` / `[Restore]` | Zoom one panel to the full height, then restore. |
| `[Find]` | Search this panel. |
| `[Compact tools]` / `[Full tools]` | One line per finished call, or the full card. |
| `[Visual]` / `[Thinking]` | Activity's visual, or back to the tool stream. |
| `[Settings]` | Display, layout and turn settings. |
| `[⌃]` / `[⌄]` | Hide or restore pane headers. |
| `[Go to]` | Jump to the same moment in the other panel. |

Drag the divider — `║` in columns, `═` in rows — to resize. Pane headers hide themselves on short terminals by default; the threshold is 32 rows of history and it is adjustable.

## Keeping tool output short

Three settings under **Activity tools** decide what finished calls look like. All survive restart.

| Setting | Turn it on for | Turn it off for |
| --- | --- | --- |
| **Finished tool calls** | One clickable line per finished call. | The whole card, every time. |
| **Repeated tool calls** | Adjacent calls to one tool merged as `read ×3`. | Each call standing alone. |
| **Codemode calls** | Nested calls as a tree under the parent. | The parent keeping its own raw output panel. |

A running call is never collapsed — you can watch it work. It folds when it finishes, after **Fold finished calls after** seconds (5 by default). Failed calls always stay separate, so an error never hides inside a group.

## Finding your way back

Every turn — one message you sent plus everything the agent did about it — gets its own colour in both panels. Look at the Activity work and you can tell which request it belongs to without reading. Four independent marks: tinted clocks, a left stripe, block tinting, and a line between turns; any combination works.

Click a block's clock and the other panel jumps to the matching moment. From a tool call, that is the reply that asked for it; from your message, that is the work it started.

## Searching

`Ctrl+F` searches the panel you last touched. Plain words match case-insensitively; combine them for precision:

| Query | Finds |
| --- | --- |
| `worker ready` | The phrase "worker ready". |
| `worker AND ready NOT failed` | Both words, but not "failed". |
| `(worker OR server) AND "ready now"` | Either word, plus the phrase. |
| `regex:worker_[0-9]+` | Names like `worker_12`. |

Search reaches the whole conversation branch — off-screen messages, hidden thinking, collapsed tool output. **Regex search needs [ripgrep](https://github.com/BurntSushi/ripgrep) installed.**

## Copying

`[Copy]` under a block copies its text, including collapsed and off-screen content, with no terminal colours or clocks. A tool copies its name, arguments, saved result and linked late output. `/stereo-view copy` does the same from the keyboard. Hide the buttons in settings and copying still works.

## Commands

| Action | Command |
| --- | --- |
| Split off / on | `/stereo-view` |
| Arrange | `/stereo-view layout rows` · `/stereo-view layout columns` |
| Swap panels | `/stereo-view swap` |
| Resize | `/stereo-view height 12` · `/stereo-view width 40` |
| Automatic height | `/stereo-view height auto` |
| Scroll | `/stereo-view scroll chat -10` |
| Zoom | `/stereo-view zoom chat` · `/stereo-view zoom activity` |
| Activity view | `/stereo-view view thinking` · `/stereo-view view visual` |
| Pick a visual | `/stereo-view visual next` · `prev` · `2` |
| Copy a block | `/stereo-view copy` |
| Settings | `/stereo-view settings` |
| Toolbar / headers | `/stereo-view toolbar` · `/stereo-view headers` · `/stereo-view both` |
| Button legend | `/stereo-view help` |
| Enter / manage plan mode | `/plan` · `/plan show` focuses the plan in the Visual view |

Shortcuts: `Ctrl+Alt+T` split, `Ctrl+Alt+S` swap, `Ctrl+Alt+V` switch Activity between tools and visuals, `Ctrl+Alt+Left/Right` resize, `Ctrl+Alt+Up/Down` change the active panel.

## Behaviour worth knowing

- Layout, sizes, panel order, compact choices, turn marks, timestamps, copy buttons and toolbar settings are saved. Zoom, split-off, which view is showing and which visual it draws are per session.
- A terminal too small for two panels shows combined history until it fits again. Your split is not forgotten.
- If your Pi version cannot render the split, or something breaks, Pi keeps running on its normal history and a panel explains what happened, offering a prefilled GitHub issue. Nothing is sent unless you submit it.
- These settings never change Pi's combined history. Tool cards stay exactly as Pi draws them.
- Missing values stay blank rather than showing zeros.

## Requirements

- Pi 1.6.0 or newer. Tested against 1.10.0.
- Node.js 22.19 or newer.
- A terminal that supports fullscreen TUI mode.
- The embedded OpenUI engine provides the rich Visual views (charts, diagrams, tables, tabs); remove any separate `pi-openui` package so the embedded engine is used.
- Also tested with [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt) 1.1.7.
- Regex search needs `ripgrep`.

## About this fork

`pi-stereo-view-visual` is an independent fork of [`pi-stereo-view`](https://github.com/alexshpunt/pi-stereo-view) by **Alexander Shpuntenko**, maintained by [Zao0](https://github.com/Zao0). The split view, compact tools, turn colours, search, copying and settings are his work. The Visual view, the `openui-visuals` skill, the embedded OpenUI engine, the chart rendering improvements and the screenshots are this fork's additions.

Both packages register the same `/stereo-view` command and the same shortcuts, so **install only one of them**. The upstream package remains the right choice if you do not need the Visual view.

## License

[MIT](LICENSE). Original work © 2026 Alexander Shpuntenko; modifications © 2026 Zao0. See [CHANGELOG.md](CHANGELOG.md) for what changed.
