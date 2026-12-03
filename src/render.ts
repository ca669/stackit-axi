// TOON rendering and loose-JSON accessors, adapted from hetzner-axi (MIT).
import { decode, encode } from "@toon-format/toon";

export type Json = Record<string, unknown>;

/** Encode one structured block as TOON. */
export function block(value: Json): string {
    return encode(value);
}

/**
 * Next-step suggestions, one per line. `encode()` would inline a primitive array
 * as a single comma-joined line, which is harder to read.
 */
export function helpBlock(lines: readonly string[]): string {
    if (lines.length === 0) return "";
    return `help[${lines.length}]:\n${lines.map((l) => `  - ${listItem(l)}`).join("\n")}`;
}

/** Quoted only when a decoder would read the bare line differently (`a: b` is an object item). */
function listItem(line: string): string {
    try {
        const decoded = obj(decode(`x[1]:\n  - ${line}`, { strict: true }));
        if (arr(decoded["x"])[0] === line) return line;
    } catch {
        // Falls through to quoting.
    }
    const escaped = line
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"')
        .replace(/\n/g, "\\n")
        .replace(/\r/g, "\\r")
        .replace(/\t/g, "\\t");
    return `"${escaped}"`;
}

/** Join blocks into one stdout payload, skipping empty ones. */
export function out(...blocks: (string | undefined)[]): string {
    return blocks.filter((b): b is string => Boolean(b)).join("\n");
}

/** `--json` payload: the TOON output decoded; text that is not TOON (help pages) comes back as `{ text }`. */
export function toJson(toon: string): string {
    let value: unknown;
    try {
        value = decode(toon, { strict: true });
    } catch {
        value = { text: toon.trimEnd() };
    }
    return `${JSON.stringify(value, null, 2)}\n`;
}

const SHELL_SAFE = /^[\w@%+=:,./-]+$/;

/** POSIX single-quoting, so a suggested command pastes back into a shell unchanged. */
export function shellQuote(value: string): string {
    return SHELL_SAFE.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

export function renderErrorOutput(message: string, code: string, suggestions: readonly string[]): string {
    return out(block({ error: message, code }), helpBlock(suggestions));
}

/** A list's count: the number when complete, "N of T total" when capped. */
export function countLine(shown: number, total: number): number | string {
    return total === shown ? shown : `${shown} of ${total} total`;
}

const MAX_STRING = 1000;

/** Truncate with a size hint so the agent knows how much it is missing. */
function truncate(text: string, limit = MAX_STRING): string {
    if (text.length <= limit) return text;
    return `${text.slice(0, limit).trimEnd()}... (truncated, ${text.length} chars total)`;
}

/** Does any string in the value exceed the limit (i.e. would `truncateDeep` change it)? */
export function hasLongString(value: unknown, limit = MAX_STRING): boolean {
    if (typeof value === "string") return value.length > limit;
    if (Array.isArray(value)) return value.some((v) => hasLongString(v, limit));
    if (value !== null && typeof value === "object") return Object.values(value).some((v) => hasLongString(v, limit));
    return false;
}

/** Deep copy with every over-long string truncated. */
export function truncateDeep(value: unknown, limit = MAX_STRING): unknown {
    if (typeof value === "string") return truncate(value, limit);
    if (Array.isArray(value)) return value.map((v) => truncateDeep(v, limit));
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, truncateDeep(v, limit)]));
    }
    return value;
}

// --- loose JSON accessors: stackit CLI payloads are untyped, keep narrowing in one place ---

export function obj(value: unknown): Json {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value));
}

export function arr(value: unknown): unknown[] {
    if (!Array.isArray(value)) return [];
    const items: unknown[] = value;
    return items;
}

export function str(value: unknown): string {
    return typeof value === "string" ? value : "";
}

export function num(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function dig(value: unknown, ...path: string[]): unknown {
    let current = value;
    for (const key of path) current = obj(current)[key];
    return current;
}

/** A display value: the string, or "-" when it is empty. */
export function orDash(value: unknown): string {
    const text = typeof value === "number" || typeof value === "boolean" ? String(value) : str(value);
    return text === "" ? "-" : text;
}

/** "2 ACTIVE; 1 STOPPED" from a list of values, most frequent first. */
export function tally(values: readonly string[]): string {
    const counts = new Map<string, number>();
    for (const value of values) counts.set(value || "unknown", (counts.get(value || "unknown") ?? 0) + 1);
    return [...counts]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([value, n]) => `${n} ${value}`)
        .join("; ");
}
