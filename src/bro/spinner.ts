/** Spinner glyphs shared by the Bro card header and body; the controller exposes the frame index into this list. */
export const BRO_SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧"] as const;

/** How long each spinner glyph stays on screen (ms). */
export const BRO_FRAME_MS = 80;

/** How often the controller clock ticks while a question runs (ms); matches the frame cadence for smooth motion. */
export const BRO_TICK_MS = 80;
