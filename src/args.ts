// Strict declarative flag parser, adapted from hetzner-axi (MIT).
import { usageError } from "./errors.js";

export interface FlagSpec {
    name: string;
    boolean?: boolean;
    /** A value flag that may be given several times; every occurrence is collected in order. */
    repeatable?: boolean;
}

export interface ParsedArgs {
    values: Map<string, string>;
    /** Every value of a repeatable flag, in order. */
    lists: Map<string, string[]>;
    bools: Set<string>;
    positionals: string[];
}

/**
 * Flags agents commonly carry over from the stackit CLI or other tools. A targeted
 * hint lets the agent self-correct in one turn instead of scanning the flag list.
 */
const RENAMED: Readonly<Record<string, string>> = {
    "--project-id": "--project",
    "-p": "--project",
    "--max": "--limit",
    "--output-format": "--json",
    "-o": "--json",
};

/** Flags that are deliberately unsupported, with the reason and the alternative. */
const REFUSED: Readonly<Record<string, string>> = {
    "--service-account-token":
        "--service-account-token is not supported (a token on the command line leaks into the process list and shell history); pass a key file with --service-account-key-path instead",
    "--only-print-access-token": "--only-print-access-token is not supported; stackit-axi never prints access tokens",
    "--assume-yes": "--assume-yes is not supported; stackit-axi never prompts",
    "-y": "-y is not supported; stackit-axi never prompts",
};

/**
 * Every flag must be declared; unknown flags fail loud with the valid set inline.
 * Supports `--flag value`, `--flag=value`, boolean flags and a `--` terminator.
 * `--help`/`-h` are always accepted (the caller prints help before parsing).
 */
export function parseArgs(args: readonly string[], specs: readonly FlagSpec[], command: string): ParsedArgs {
    const byName = new Map(specs.map((spec) => [spec.name, spec]));
    const parsed: ParsedArgs = { values: new Map(), lists: new Map(), bools: new Set(), positionals: [] };
    const unknown: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const token = args[i] ?? "";
        if (token === "--") {
            parsed.positionals.push(...args.slice(i + 1));
            break;
        }
        if (token === "-" || !token.startsWith("-")) {
            parsed.positionals.push(token);
            continue;
        }
        const eq = token.indexOf("=");
        const name = eq === -1 ? token : token.slice(0, eq);
        const inlineValue = eq === -1 ? undefined : token.slice(eq + 1);
        if (name === "--help" || name === "-h") continue;
        const spec = byName.get(name);
        if (!spec) {
            if (!unknown.includes(name)) unknown.push(name);
            continue;
        }
        if (spec.boolean) {
            if (inlineValue !== undefined) {
                throw usageError(`${spec.name} does not take a value`, [`Run \`${command} --help\``]);
            }
            parsed.bools.add(spec.name);
            continue;
        }
        let value = inlineValue;
        if (value === undefined) {
            const next = args[i + 1];
            if (next === undefined || next === "--" || byName.has(next)) {
                throw usageError(`${spec.name} requires a value`, [`Run \`${command} --help\``]);
            }
            value = next;
            i++;
        }
        if (value.trim() === "") throw usageError(`${spec.name} requires a non-empty value`);
        if (spec.repeatable) {
            parsed.lists.set(spec.name, [...(parsed.lists.get(spec.name) ?? []), value]);
            continue;
        }
        if (parsed.values.has(spec.name)) throw usageError(`${spec.name} may only be given once`);
        parsed.values.set(spec.name, value);
    }
    if (unknown.length > 0) {
        const valid = specs.map((s) => s.name).join(", ") || "(none)";
        const hints = unknown.flatMap((name) => {
            const refused = REFUSED[name];
            if (refused) return [refused];
            if (name === "--all" && byName.has("--limit"))
                return ["--all is not supported here; use --limit 1000 instead"];
            const renamed = RENAMED[name];
            if (renamed === "--json") return [`${name} is not supported; add --json for JSON output`];
            if (renamed && byName.has(renamed)) return [`${name} is not supported here; use ${renamed} instead`];
            return [];
        });
        throw usageError(`unknown flag${unknown.length > 1 ? "s" : ""} ${unknown.join(", ")} for \`${command}\``, [
            ...hints,
            `valid flags for \`${command}\`: ${valid} (--help and --json always allowed)`,
        ]);
    }
    return parsed;
}

export function flag(parsed: ParsedArgs, name: string): string | undefined {
    return parsed.values.get(name);
}

/** Every value of a repeatable flag, in order; empty when it was not given. */
export function flags(parsed: ParsedArgs, name: string): string[] {
    return [...(parsed.lists.get(name) ?? [])];
}

/** A value flag that must be given; missing is a usage error with the usage line. */
export function requireFlag(parsed: ParsedArgs, name: string, usage: string): string {
    const value = flag(parsed, name);
    if (value === undefined) throw usageError(`${name} is required`, [`usage: ${usage}`]);
    return value;
}

export function bool(parsed: ParsedArgs, name: string): boolean {
    return parsed.bools.has(name);
}

export function intFlag(
    parsed: ParsedArgs,
    name: string,
    fallback: number,
    range: { min: number; max: number },
): number {
    const raw = flag(parsed, name);
    if (raw === undefined) return fallback;
    if (!/^\d+$/.test(raw)) throw usageError(`${name} must be a whole number, got '${raw}'`);
    const value = Number(raw);
    if (value < range.min || value > range.max) {
        throw usageError(`${name} must be between ${range.min} and ${range.max}, got ${value}`);
    }
    return value;
}

/** Require between `min` and `max` positionals; extra or missing ones are usage errors. */
export function expectPositionals(parsed: ParsedArgs, min: number, max: number, usage: string): string[] {
    const count = parsed.positionals.length;
    if (count < min) throw usageError("missing argument", [`usage: ${usage}`]);
    if (count > max) throw usageError(`unexpected argument '${parsed.positionals[max] ?? ""}'`, [`usage: ${usage}`]);
    return parsed.positionals;
}
