import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ShowHistoryEntry, ShowPromptView } from "./prompt.ts";

type CapturedTurn = { entries: string[]; startsTurn: boolean };
type BroSource = { text: string; label?: string };

function showTextContent(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	let text = "";
	for (const part of content) {
		if (part && typeof part === "object" && (part as { type?: string }).type === "text") {
			text += `${(part as { text?: string }).text ?? ""}
`;
		}
	}
	return text.trim();
}

export type ShowViewKind = "mermaid" | "svg" | "html";
export type ShowView = { kind: ShowViewKind; title: string; source: string };
export type ParsedShowReply = { summary: string; views: ShowView[] };

export type ShowThread = {
	sessionKey?: string;
	transcript?: { text: string; label?: string };
	turns: ShowHistoryEntry[];
	currentViews: ShowView[];
	previousViews?: ShowView[];
	model?: string;
	preferences?: boolean;
	draft?: string;
};

export const MAX_SHOW_TURNS_STORED = 20;
export const MAX_SHOW_VIEWS_CHARS = 120_000;
export const MAX_TEXT_LENGTH = 100_000;

export function showEntriesForMessage(message: { role?: string; content?: unknown }): string[] {
	if (message.role === "user") {
		const text = showTextContent(message.content);
		return text ? [`## user\n${JSON.stringify(text)}`] : [];
	}
	if (message.role === "assistant") {
		const text = showTextContent(message.content);
		return text ? [`## assistant\n${JSON.stringify(text)}`] : [];
	}
	return [];
}

function serializeShowTurns(turns: readonly CapturedTurn[]): string {
	return turns.flatMap((turn) => turn.entries).join("\n\n");
}

export function captureShowTranscript(ctx: ExtensionContext, turnsRequested: number, maxLength = MAX_TEXT_LENGTH): BroSource | undefined {
	if (!Number.isSafeInteger(maxLength) || maxLength < 128) throw new Error("Transcript limit must be an integer of at least 128 characters.");
	const turns: CapturedTurn[] = [];
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "message") continue;
		const message = entry.message as { role?: string; stopReason?: string };
		// Aborted assistant text is a half-written claim, not a report.
		if (message.role === "assistant" && message.stopReason === "abort") continue;
		const entries = showEntriesForMessage(message);
		// A user message always marks a turn boundary even when it has no
		// capturable text (image-only, whitespace-only): the turn must still
		// count, or /bro show 1 would silently over-capture earlier turns.
		if (message.role === "user") turns.push({ entries, startsTurn: true });
		else if (entries.length) turns.push({ entries, startsTurn: false });
	}

	let start = 0;
	let seen = 0;
	for (let index = turns.length - 1; index >= 0; index -= 1) {
		if (!turns[index]!.startsTurn) continue;
		seen += 1;
		if (seen === turnsRequested) {
			start = index;
			break;
		}
	}
	if (seen === 0) return undefined;

	let text = serializeShowTurns(turns.slice(start));
	while (text.length > maxLength && start < turns.length - 1) {
		let next = turns.length;
		for (let index = start + 1; index < turns.length; index += 1) {
			if (turns[index]!.startsTurn) {
				next = index;
				break;
			}
		}
		if (next >= turns.length) break;
		start = next;
		text = serializeShowTurns(turns.slice(start));
	}
	if (text.length > maxLength) {
		// Prefer the newest complete messages even within an oversized single turn.
		const entries = turns.slice(start).flatMap((turn) => turn.entries);
		const notice = "[… earlier messages truncated …]\n";
		while (entries.length > 1 && entries.join("\n\n").length + notice.length > maxLength) entries.shift();
		text = entries.join("\n\n");
		if (text.length + notice.length > maxLength) {
			const newline = text.indexOf("\n");
			const header = text.slice(0, newline);
			const content = JSON.parse(text.slice(newline + 1)) as string;
			const marker = "[… earlier text truncated …] ";
			let tail = content.slice(-(maxLength - header.length - marker.length - 8));
			while (`${header}\n${JSON.stringify(marker + tail)}`.length > maxLength) tail = tail.slice(Math.max(1, Math.floor(tail.length / 10)));
			text = `${header}\n${JSON.stringify(marker + tail)}`;
		} else text = notice + text;
	}
	const kept = turns.slice(start).filter((turn) => turn.startsTurn).length;
	return { text: text.trim(), label: `last ${Math.max(1, kept)} turn${kept > 1 ? "s" : ""} · conversation only` };
}

export interface ParsedShowArguments {
	// undefined means "use the configured default"; invalid leading numeric tokens report `invalid` instead.
	requested?: string;
	steering: string;
	invalid: boolean;
}

// A leading token is only ever treated as the turn count, never as the start of the query — so
// "/bro show 1 404 handler" is count 1, query "404 handler", not an ambiguous double-numeric query.
export function parseShowArguments(value: string): ParsedShowArguments {
	const trimmed = value.trim();
	const firstSpace = trimmed.search(/\s/);
	const firstToken = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
	const looksLikeCount = firstToken !== "" && /^-?\d+(?:\.\d+)?$/.test(firstToken);
	if (!looksLikeCount) return { steering: trimmed, invalid: false };

	// Slicing the raw remainder (instead of split(/\s+/).join(" ")) keeps the query's original spacing intact.
	const steering = firstSpace === -1 ? "" : trimmed.slice(firstSpace).replace(/^\s+/, "");
	const valid = /^[1-9]\d*$/.test(firstToken) && Number.isSafeInteger(Number(firstToken));
	return { requested: valid ? firstToken : undefined, steering, invalid: !valid };
}

const VISUAL_FENCE_KINDS = new Set<string>(["mermaid", "svg", "html"]);

function parseFenceInfo(info: string): { kind: string; title?: string } {
	const trimmed = info.trim();
	if (!trimmed) return { kind: "" };
	const firstSpace = trimmed.search(/\s/);
	const kind = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
	const rest = firstSpace === -1 ? "" : trimmed.slice(firstSpace).trim();
	const titleMatch = /(?:^|\s)title=(?:"([^"]*)"|'([^']*)')/.exec(rest);
	const title = (titleMatch?.[1] ?? titleMatch?.[2])?.trim();
	return { kind, ...(title ? { title } : {}) };
}

// Structural CommonMark-style fence parser: tracks fence char (` or ~) and length (>= 3),
// supports nested code blocks inside longer fences, extracts title="..." from the fence
// info string, and resolves preceding ## / ### headings only outside fences.
export function parseShowReply(text: string): ParsedShowReply {
	const lines = text.split(/\r?\n/);
	const views: ShowView[] = [];
	const summaryLines: string[] = [];

	let pendingHeading: { text: string; lineIndex: number } | undefined;
	let activeFence:
		| {
				char: "`" | "~";
				length: number;
				kind: string;
				title?: string;
				isVisual: boolean;
				rawLines: string[];
				bodyLines: string[];
				headingLineIndex?: number;
		  }
		| undefined;

	const dropSummaryHeading = (lineIndex: number | undefined) => {
		if (lineIndex === undefined) return;
		summaryLines[lineIndex] = "";
	};

	for (const line of lines) {
		if (!activeFence) {
			const openMatch = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
			const fenceSeq = openMatch?.[1];
			const info = openMatch?.[2] ?? "";
			// Per CommonMark, backtick fence info strings cannot contain backticks.
			if (fenceSeq && !(fenceSeq[0] === "`" && info.includes("`"))) {
				const parsed = parseFenceInfo(info);
				const isVisual = VISUAL_FENCE_KINDS.has(parsed.kind);
				activeFence = {
					char: fenceSeq[0] as "`" | "~",
					length: fenceSeq.length,
					kind: parsed.kind,
					title: parsed.title ?? (isVisual ? pendingHeading?.text : undefined),
					isVisual,
					rawLines: [line],
					bodyLines: [],
					headingLineIndex: isVisual && !parsed.title ? pendingHeading?.lineIndex : undefined,
				};
				pendingHeading = undefined;
				continue;
			}

			const headingMatch = /^ {0,3}#{2,3}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
			if (headingMatch) {
				pendingHeading = { text: headingMatch[1]!.trim(), lineIndex: summaryLines.length };
				summaryLines.push(line);
				continue;
			}

			if (line.trim() !== "") pendingHeading = undefined;
			summaryLines.push(line);
			continue;
		}

		// Inside a fence: check for closing fence of same char and >= opening length.
		const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
		if (closeMatch && closeMatch[1]![0] === activeFence.char && closeMatch[1]!.length >= activeFence.length) {
			if (activeFence.isVisual) {
				const source = activeFence.bodyLines.join("\n").trim();
				if (source) {
					dropSummaryHeading(activeFence.headingLineIndex);
					views.push({
						kind: activeFence.kind as ShowViewKind,
						title: activeFence.title?.trim() || `View ${views.length + 1}`,
						source,
					});
				}
			} else {
				summaryLines.push(...activeFence.rawLines, line);
			}
			activeFence = undefined;
			continue;
		}

		activeFence.rawLines.push(line);
		activeFence.bodyLines.push(line);
	}

	// If a fence was unclosed at EOF, preserve non-visual text in summary (or drop incomplete visual).
	if (activeFence) {
		if (activeFence.isVisual) {
			const source = activeFence.bodyLines.join("\n").trim();
			if (source) {
				dropSummaryHeading(activeFence.headingLineIndex);
				views.push({
					kind: activeFence.kind as ShowViewKind,
					title: activeFence.title?.trim() || `View ${views.length + 1}`,
					source,
				});
			}
		} else {
			summaryLines.push(...activeFence.rawLines);
		}
	}

	const summary = summaryLines
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return { summary, views };
}

export function resolveShowThread(existing: ShowThread | undefined): ShowThread {
	return existing ?? { turns: [], currentViews: [] };
}

export function boundShowViews(views: readonly ShowView[], maxChars = MAX_SHOW_VIEWS_CHARS): ShowView[] {
	const kept: ShowView[] = [];
	let total = 0;
	for (const view of views) {
		const size = view.title.length + view.source.length;
		if (kept.length > 0 && total + size > maxChars) break;
		const source = size > maxChars ? view.source.slice(0, Math.max(0, maxChars - view.title.length)) : view.source;
		kept.push({ kind: view.kind, title: view.title, source });
		total += view.title.length + source.length;
	}
	return kept;
}

export function appendShowTurn(
	thread: ShowThread,
	request: string,
	reply: ParsedShowReply,
	meta: { model?: string; preferences?: boolean } = {},
): void {
	const bounded = reply.views.length > 0 ? boundShowViews(reply.views) : [];
	const summary = reply.summary || (bounded.length ? `Generated ${bounded.length} visual view${bounded.length > 1 ? "s" : ""}.` : "");
	const nextTurns = [
		...thread.turns,
		{
			request,
			summary,
			viewTitles: bounded.map((view) => view.title),
		},
	];
	thread.turns = nextTurns.slice(-MAX_SHOW_TURNS_STORED);
	thread.previousViews = [...thread.currentViews];
	if (bounded.length > 0) thread.currentViews = bounded;
	if (meta.model !== undefined) thread.model = meta.model;
	if (meta.preferences !== undefined) thread.preferences = meta.preferences;
}