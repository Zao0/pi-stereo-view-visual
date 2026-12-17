/** Type alias kept for settings compatibility. Shortcuts have no runtime role. */
export type KeyId = string;

export const DEFAULT_INTERACTION_SHORTCUT: KeyId = "shift+ctrl+s";
export const PLAN_PANE_TOGGLE_KEY: KeyId = "f4";
export const PLAN_PANE_ADJUST_KEYS: readonly (readonly [KeyId, string])[] = [
  ["f10", "21"],
  ["f11", "23"],
  ["f12", "24"],
];

/** No shortcut normalization is needed now; accepted values are preserved as plain strings. */
export function normalizeInteractionShortcut(value: unknown): KeyId | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

export function formatInteractionShortcut(key: KeyId): string {
  return key;
}
