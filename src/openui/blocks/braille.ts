// A dot canvas drawn with braille characters: 2 x 4 dots per cell, square dots in a 1:2 cell.
import { cell, EMPTY, type Cell } from "../diagram/canvas.ts";

const BITS = [
	[0x01, 0x02, 0x04, 0x40],
	[0x08, 0x10, 0x20, 0x80],
];

const POP = new Uint8Array(256);
for (let i = 1; i < 256; i++) POP[i] = POP[i >> 1] + (i & 1);

export class Dots {
	readonly cols: number;
	readonly rows: number;
	readonly w: number;
	readonly h: number;
	readonly bits: Uint8Array;
	readonly owner: Int16Array;
	/**
	 * Layered mode: each owner's own dot mask per cell lets crossing series share a cell without the last one drawn
	 * claiming the whole cell. Grid marks (owner 99) fill only cells no series dot touches.
	 */
	private readonly masks?: Map<number, Uint8Array>;
	constructor(cols: number, rows: number, layered = false) {
		this.cols = cols;
		this.rows = rows;
		this.w = cols * 2;
		this.h = rows * 4;
		this.bits = new Uint8Array(cols * rows);
		this.owner = new Int16Array(cols * rows).fill(-1);
		if (layered) this.masks = new Map();
	}
	set(x: number, y: number, owner: number): void {
		x = Math.round(x);
		y = Math.round(y);
		if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
		const c = (y >> 2) * this.cols + (x >> 1);
		const bit = BITS[x & 1][y & 3];
		this.bits[c] |= bit;
		this.owner[c] = owner;
		if (!this.masks) return;
		let m = this.masks.get(owner);
		if (!m) {
			m = new Uint8Array(this.cols * this.rows);
			this.masks.set(owner, m);
		}
		m[c] |= bit;
	}
	line(x0: number, y0: number, x1: number, y1: number, owner: number): void {
		x0 = Math.round(x0);
		y0 = Math.round(y0);
		x1 = Math.round(x1);
		y1 = Math.round(y1);
		const dx = Math.abs(x1 - x0);
		const dy = -Math.abs(y1 - y0);
		const sx = x0 < x1 ? 1 : -1;
		const sy = y0 < y1 ? 1 : -1;
		let err = dx + dy;
		for (let guard = 0; guard < 100000; guard++) {
			this.set(x0, y0, owner);
			if (x0 === x1 && y0 === y1) break;
			const e2 = 2 * err;
			if (e2 >= dy) {
				err += dy;
				x0 += sx;
			}
			if (e2 <= dx) {
				err += dx;
				y0 += sy;
			}
		}
	}
	/** In layered mode the series with the most dots in a cell colours it; grid only fills cells no series touches. */
	private cellOwner(c: number): number {
		const masks = this.masks;
		if (!masks) return this.owner[c];
		let best = -1;
		let bestScore = -1;
		let grid = -1;
		for (const [owner, m] of masks) {
			const b = m[c];
			if (!b) continue;
			if (owner === 99) {
				grid = owner;
				continue;
			}
			const score = POP[b];
			if (score > bestScore) {
				bestScore = score;
				best = owner;
			}
		}
		return best >= 0 ? best : grid >= 0 ? grid : this.owner[c];
	}
	rows2cells(roleFor: (owner: number) => string): Cell[][] {
		const out: Cell[][] = [];
		for (let r = 0; r < this.rows; r++) {
			const row: Cell[] = [];
			for (let c = 0; c < this.cols; c++) {
				const index = r * this.cols + c;
				const b = this.bits[index];
				row.push(b ? cell(String.fromCharCode(0x2800 + b), roleFor(this.cellOwner(index))) : EMPTY);
			}
			out.push(row);
		}
		return out;
	}
}

export function niceNum(x: number, round: boolean): number {
	if (x <= 0) return 1;
	const exp = Math.floor(Math.log10(x));
	const f = x / 10 ** exp;
	const nf = round ? (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) : f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
	return nf * 10 ** exp;
}

/** Round to 12 significant digits so axis bounds do not show floating point noise such as 0.30000000000000004. */
function clean(v: number): number {
	return Number.parseFloat(v.toPrecision(12));
}

/** A nice axis domain and step for a span: step is 1, 2, 2.5, 5 or 10 times a power of ten. */
export function niceDomain(lo: number, hi: number, count = 4): { lo: number; hi: number; step: number } {
	if (!Number.isFinite(lo)) lo = 0;
	if (!Number.isFinite(hi)) hi = lo + 1;
	if (lo > hi) [lo, hi] = [hi, lo];
	if (lo === hi) {
		const pad = lo === 0 ? 1 : Math.abs(lo) * 0.1;
		lo = clean(lo - pad);
		hi = clean(hi + pad);
	}
	const span = hi - lo;
	if (!Number.isFinite(span) || span <= 0) return { lo, hi, step: Math.abs(hi) || 1 };
	let raw = span / Math.max(1, count);
	if (!Number.isFinite(raw) || raw <= 0) raw = span;
	const exp = Math.floor(Math.log10(raw));
	const pow = 10 ** exp;
	const frac = raw / pow;
	const mult = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10;
	let step = mult * pow;
	if (!Number.isFinite(step) || step <= 0) step = raw;
	let nlo = Math.floor(lo / step) * step;
	let nhi = Math.ceil(hi / step) * step;
	if (!Number.isFinite(nlo) || !Number.isFinite(nhi)) return { lo, hi, step };
	nlo = clean(nlo);
	nhi = clean(nhi);
	if (nhi <= nlo) nhi = clean(nlo + step);
	return { lo: nlo, hi: nhi, step: clean(step) };
}

/** Evenly spaced tick values including both domain ends (at most 25 ticks, even for extreme spans). */
export function tickValues(lo: number, hi: number, step: number): number[] {
	const span = hi - lo;
	if (!(span > 0) || !(step > 0) || !Number.isFinite(span) || !Number.isFinite(step)) return [lo, hi];
	const count = Math.min(24, Math.max(1, Math.round(span / step)));
	const use = span / count;
	const out: number[] = [];
	for (let i = 0; i <= count; i++) {
		const v = clean(lo + i * use);
		if (out.length && v === out[out.length - 1]) continue;
		out.push(v);
	}
	return out;
}

function decimalsOf(n: number): number {
	if (!Number.isFinite(n) || n === 0) return 0;
	const s = Number.parseFloat(n.toPrecision(6)).toString();
	const e = s.indexOf("e-");
	if (e >= 0) return Math.min(6, Number.parseInt(s.slice(e + 2), 10));
	if (s.includes("e+")) return 0;
	const dot = s.indexOf(".");
	return dot < 0 ? 0 : Math.min(6, s.length - dot - 1);
}

/** One formatter for a whole axis: shared suffix (k/M/B) and shared decimal places, e.g. 0, 2.5, 5 or 12k, 14k. */
export function tickFormatter(ticks: number[], step: number): (v: number) => string {
	const finite = ticks.filter(Number.isFinite);
	const maxAbs = Math.max(0, ...finite.map((t) => Math.abs(t)));
	if (!Number.isFinite(maxAbs)) return (v) => String(v);
	if (maxAbs >= 1e15) return (v) => (v === 0 ? "0" : v.toExponential(1));
	const suffix = maxAbs >= 1e9 ? "B" : maxAbs >= 1e6 ? "M" : maxAbs >= 1e4 ? "k" : "";
	const scale = suffix === "B" ? 1e9 : suffix === "M" ? 1e6 : suffix === "k" ? 1e3 : 1;
	const decimals = Math.min(6, decimalsOf(Math.abs(step) / scale));
	return (v: number) => {
		if (!Number.isFinite(v)) return "?";
		if (v === 0) return "0";
		const raw = (v / scale).toFixed(decimals);
		let text = raw.includes(".") ? raw.replace(/0+$/, "").replace(/\.$/, "") : raw;
		if (text === "-0") text = "0";
		return `${text}${suffix}`;
	};
}

export function fmtNum(v: number): string {
	if (!Number.isFinite(v)) return "?";
	const a = Math.abs(v);
	if (a >= 1e6) return `${+(v / 1e6).toFixed(1)}M`;
	if (a >= 1e4) return `${+(v / 1e3).toFixed(1)}k`;
	if (Number.isInteger(v)) return String(v);
	return String(+v.toFixed(a < 1 ? 3 : a < 100 ? 2 : 1));
}

/** monotone cubic interpolation (no overshoot) evaluated at x */
export function monotone(xs: number[], ys: number[]): (x: number) => number {
	const n = xs.length;
	if (n === 1) return () => ys[0];
	const d: number[] = [];
	const m: number[] = new Array(n).fill(0);
	for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i] || 1));
	m[0] = d[0];
	m[n - 1] = d[n - 2];
	for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
	for (let i = 0; i < n - 1; i++) {
		if (d[i] === 0) {
			m[i] = 0;
			m[i + 1] = 0;
			continue;
		}
		const a = m[i] / d[i];
		const b = m[i + 1] / d[i];
		const s = a * a + b * b;
		if (s > 9) {
			const t = 3 / Math.sqrt(s);
			m[i] = t * a * d[i];
			m[i + 1] = t * b * d[i];
		}
	}
	return (x: number) => {
		let i = 0;
		while (i < n - 2 && x > xs[i + 1]) i++;
		const h = xs[i + 1] - xs[i] || 1;
		const t = Math.min(1, Math.max(0, (x - xs[i]) / h));
		const t2 = t * t;
		const t3 = t2 * t;
		return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
	};
}
