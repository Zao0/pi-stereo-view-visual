---
name: openui-visuals
description: Draw charts, graphs, diagrams, dashboards and other visuals in the terminal with pi-openui's render_widget tool. Use whenever the user asks to see data as a chart, graph, plot, diagram, dashboard or comparison.
---

# Draw with pi-openui

When the user asks for a chart, graph, diagram, dashboard or any visual summary, draw it with **pi-openui**'s `render_widget` tool instead of ASCII art or a static image.

1. Once per session, before the first draw: `render_widget({ reference: true })` to read the component signatures. Never guess them.
2. One widget per reply. Organize sections with `Tabs` or `Card`, not several widgets.
3. If the call returns errors, fix exactly those errors and call it again with the full corrected source.
4. After it succeeds, reply with at most one short sentence. Do not repeat the widget's data in prose.
5. A single value or a short answer is plain text, not a widget.

The widget shows in the user's pi-stereo-view Activity panel: the finished call is one `◈ Visual N` row, and clicking it (or `Ctrl+Alt+V`) draws the widget full-width in the Visual view, where its tabs and buttons work. Run `/openui-gallery` to see sample widgets.
