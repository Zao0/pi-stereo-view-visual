import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_BRO_MODE, type BroMode, parseBroMode } from "./prompt.ts";
import { isRecord } from "./util.ts";
import type { BackendSelection } from "./contract.ts";

/** Plan: Pi-only backend, same settings file as pi-bro (bro-settings.json) so existing choices are kept. */
export const PI_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type PiEffort = (typeof PI_EFFORTS)[number];
export type BroEffort = "default" | PiEffort;

export type BroSettings = {
  model: string;
  effort: BroEffort;
  mode: BroMode;
  showTurns: number;
};

export const DEFAULT_SHOW_TURNS = 1;

export type BroSettingsFile = {
  version?: number;
  default?: { backend?: string; model?: unknown; effort?: unknown };
  model?: unknown;
  effort?: unknown;
  backend?: unknown;
  mode?: unknown;
  showTurns?: unknown;
  /** Legacy full-permission flag: read harmlessly and ignored; Bro is always conversation-only. */
  full?: unknown;
};

export function settingsFile(): string {
  return join(getAgentDir(), "bro-settings.json");
}

export function parsePiModel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const separator = trimmed.indexOf("/");
  if (separator <= 0 || separator === trimmed.length - 1) return undefined;
  return trimmed;
}

export function parsePiEffort(value: unknown, context = "Bro"): PiEffort | "default" {
  if (value === undefined || value === "default") return "default";
  if (typeof value === "string" && (PI_EFFORTS as readonly string[]).includes(value)) return value as PiEffort;
  throw new Error(`${context}: effort must be one of ${["default", ...PI_EFFORTS].join(", ")}.`);
}

/** Parse the on-disk file; the default block wins, and only a Pi default is used (CLI backends are not vendored). */
export function parseBroSettings(value: unknown, fallbackModel = ""): BroSettings {
  if (!isRecord(value)) throw new Error("expected a JSON object");
  const source = value as BroSettingsFile;
  const base = isRecord(source.default) ? (source.default as Record<string, unknown>) : source;
  const model = parsePiModel(base.model) ?? fallbackModel;
  const effort = parsePiEffort(base.effort);
  const mode = parseBroMode(source.mode) ?? DEFAULT_BRO_MODE;
  const showTurns =
    typeof source.showTurns === "number" && Number.isSafeInteger(source.showTurns) && source.showTurns >= 1 && source.showTurns <= 20
      ? source.showTurns
      : DEFAULT_SHOW_TURNS;
  return { model, effort, mode, showTurns };
}

/**
 * Read the shared settings file. Bro does not inherit the main window's model: a missing file or model reads
 * as model "", and the user picks one with /model in the Bro view.
 */
export async function readSettings(): Promise<BroSettings> {
  try {
    const text = await readFile(settingsFile(), "utf8");
    return parseBroSettings(JSON.parse(text));
  } catch {
    return { model: "", effort: "default", mode: DEFAULT_BRO_MODE, showTurns: DEFAULT_SHOW_TURNS };
  }
}

/** Create the settings file on first use (with no model) so /model has a stable file to edit. */
export async function ensureSettingsFile(): Promise<BroSettings> {
  const settings = await readSettings();
  try {
    await mkdir(getAgentDir(), { recursive: true });
    await writeFile(
      settingsFile(),
      `${JSON.stringify({ version: 2, default: { backend: "pi", model: settings.model, effort: settings.effort }, mode: settings.mode, showTurns: settings.showTurns }, null, 2)}\n`,
      { encoding: "utf8", flag: "wx", mode: 0o600 },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return settings;
}

/**
 * Save a chosen model (provider/id) as the Pi default, keeping the rest of the shared pi-bro file intact
 * (mode, showTurns, overrides, backend, effort). Written atomically through a temp file.
 */
export async function writeModel(model: string): Promise<void> {
  const value = parsePiModel(model);
  if (!value) throw new Error("Model must be a <provider>/<id> pair.");
  await mkdir(getAgentDir(), { recursive: true });
  let document: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(await readFile(settingsFile(), "utf8"));
    if (isRecord(parsed)) document = { ...parsed };
  } catch {
    // Missing or malformed: write a fresh document below.
  }
  const currentDefault = isRecord(document.default) ? { ...document.default } : {};
  document.version = typeof document.version === "number" ? document.version : 2;
  const defaultBlock: Record<string, unknown> = { ...currentDefault, backend: "pi", model: value };
  if (defaultBlock.effort === undefined) defaultBlock.effort = "default";
  document.default = defaultBlock;
  if (document.mode === undefined) document.mode = DEFAULT_BRO_MODE;
  if (document.showTurns === undefined) document.showTurns = DEFAULT_SHOW_TURNS;
  const target = settingsFile();
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temporary, target);
}

/** The Pi-only backend selection for a capability ("btw"). */
export function selectionFor(settings: BroSettings): BackendSelection {
  return (
    settings.effort === "default"
      ? { backend: "pi", model: settings.model }
      : { backend: "pi", model: settings.model, effort: settings.effort }
  ) as BackendSelection;
}

export function selectionLabel(selection: BackendSelection): string {
  return `${selection.model} · ${selection.effort ?? "default"}`;
}
