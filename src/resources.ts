import { bool, expectPositionals, flag, type FlagSpec, intFlag, parseArgs, type ParsedArgs } from "./args.js";
import { CONTEXT_FLAGS, contextFlags, requireProject, resolveContext, type ResolvedContext } from "./context.js";
import { axiError, usageError } from "./errors.js";
import {
    arr,
    block,
    countLine,
    hasLongString,
    helpBlock,
    type Json,
    obj,
    out,
    shellQuote,
    str,
    truncateDeep,
} from "./render.js";
import { looksLikeFlag, runStackit } from "./stackit.js";
import { isUuid } from "./validate.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 1000;
export const LIST_FLAGS: readonly FlagSpec[] = [
    ...CONTEXT_FLAGS,
    { name: "--limit" },
    { name: "--full", boolean: true },
    { name: "--fields" },
];
export const SHOW_FLAGS: readonly FlagSpec[] = [...CONTEXT_FLAGS, { name: "--full", boolean: true }];

/** Pre-computed aggregates: fields for the list, and a short text for the home overview. */
export interface Summary {
    fields: Json;
    short: string;
}

/** One listable StackIT resource and how stackit-axi presents it. */
export interface ResourceDef {
    /** stackit-axi command words, e.g. "server" or "dns zone". */
    cmd: string;
    /** Singular noun for messages, e.g. "server". */
    noun: string;
    /** Plural, also the output key of the list, e.g. "servers". */
    plural: string;
    /** stackit command paths (allowlisted in stackit.ts). */
    listCommand: string;
    describeCommand: string;
    /** Service name for SERVICE_NOT_ENABLED messages. */
    service: string;
    /** How `show` addresses an item: by ID or exact name, by name only (stackit-native), or by ID only. */
    ref: "id-or-name" | "name" | "id";
    /** Placeholder in help lines, e.g. "<id|name>". */
    refLabel: string;
    /** Wrapper keys the describe JSON may use around the object (handled defensively). */
    wrappers?: readonly string[];
    /** Top-level keys of the list items that `--fields` may add (from the SDK model). */
    fields: readonly string[];
    /** The object `--fields` reads from; defaults to the raw item. */
    fieldSource?: (item: Json) => Json;
    /** The item's ID; defaults to `id`. */
    id?: (item: Json) => string;
    /** Default list row: 3-4 fields. */
    row: (item: Json) => Json;
    /** Sort key: name first, then the ID. */
    sortKey: (item: Json) => string;
    /** Aggregates over all items (not only the shown ones), shared by the list and the home view. */
    summarize?: (items: readonly Json[]) => Summary;
    /** The stackit CLI returns at most this many list items (server-side page size): a list this long may be incomplete. */
    cliCap?: number;
    /** Curated `show` output. */
    detail: (item: Json) => Json;
    /** `--full` output for one item; defaults to the object with long strings truncated. */
    full?: (item: Json) => Json;
    /** Does a non-ID reference match this list item? Defaults to exact `name`. */
    matches?: (item: Json, ref: string) => boolean;
    /** Help lines after `show`. */
    showHelp?: (item: Json, context: ResolvedContext) => string[];
}

/** What name matching needs from a resource. */
export type MatchDef = Pick<ResourceDef, "cmd" | "noun" | "plural" | "matches" | "id">;

export function idOf(item: Json): string {
    return str(item["id"]);
}

/** List output is an array of SDK models (`null` when empty); accept an `{items: [...]}` wrapper defensively. */
export function listItems(value: unknown): Json[] {
    const items = Array.isArray(value) ? value : arr(obj(value)["items"]);
    return items.map(obj);
}

/** Describe output is one SDK model; some CLI versions wrap it (`{item: {...}}`). */
export function unwrap(value: unknown, wrappers: readonly string[] = []): Json {
    const object = obj(value);
    if ("id" in object || "name" in object) return object;
    for (const key of ["item", ...wrappers]) {
        const inner = obj(object[key]);
        if (Object.keys(inner).length > 0) return inner;
    }
    return object;
}

/** `--full` output: the complete object, untruncated (the escape hatch for truncated `show` values). */
export function fullObject(item: Json): Json {
    return item;
}

export function sortItems(
    items: readonly Json[],
    sortKey: (item: Json) => string,
    id: (item: Json) => string = idOf,
): Json[] {
    return [...items].sort((a, b) => sortKey(a).localeCompare(sortKey(b)) || id(a).localeCompare(id(b)));
}

/** "k=v, k2=v2" (a label without a value is the bare key) or "-". */
export function formatLabels(labels: unknown): string {
    const entries = Object.entries(obj(labels));
    return entries.length === 0
        ? "-"
        : entries
              .map(([k, v]) =>
                  v === null || v === undefined ? k : `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`,
              )
              .join(", ");
}

export function joined(values: unknown, pick: (value: unknown) => string = str): string {
    const parts = arr(values).map(pick).filter(Boolean);
    return parts.length === 0 ? "-" : parts.join(", ");
}

/** Where "0 servers" happened, for definitive empty states. */
export function scope(context: ResolvedContext): string {
    return context.projectId ? `project ${context.projectId} (${context.region})` : `region ${context.region}`;
}

/** Did the list reach the stackit CLI's cap, so that more items may exist? */
export function isCapped(def: Pick<ResourceDef, "cliCap">, items: readonly unknown[]): boolean {
    return def.cliCap !== undefined && items.length >= def.cliCap;
}

/** The home overview value: a count, with the summary when there is one. */
export function overviewValue(def: ResourceDef, items: readonly Json[]): string | number {
    const count = isCapped(def, items) ? `${items.length}+` : items.length;
    if (items.length === 0 || !def.summarize) return count;
    return `${count} (${def.summarize(items).short})`;
}

/** Refuses a reference that the stackit CLI would read as a flag. */
export function assertRef(noun: string, ref: string): void {
    if (looksLikeFlag(ref)) throw usageError(`invalid ${noun} reference '${ref}'`);
}

export interface ListOptions {
    limit: number;
    full: boolean;
    fields: string[];
}

export function listOptions(parsed: ParsedArgs, available: readonly string[], command: string): ListOptions {
    const limit = intFlag(parsed, "--limit", DEFAULT_LIMIT, { min: 1, max: MAX_LIMIT });
    const full = bool(parsed, "--full");
    const raw = flag(parsed, "--fields");
    if (raw === undefined) return { limit, full, fields: [] };
    if (full) throw usageError("--fields and --full cannot be combined", [`Run \`${command} --help\``]);
    const fields = [
        ...new Set(
            raw
                .split(",")
                .map((f) => f.trim())
                .filter(Boolean),
        ),
    ];
    const unknown = fields.filter((f) => !available.includes(f));
    if (unknown.length > 0 || fields.length === 0) {
        throw usageError(`unknown field${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ") || "(none)"}`, [
            `available --fields for \`${command}\`: ${available.join(", ")}`,
        ]);
    }
    return { limit, full, fields };
}

export interface ListView {
    cmd: string;
    plural: string;
    items: readonly Json[];
    options: ListOptions;
    row: (item: Json) => Json;
    fullRow: (item: Json) => Json;
    /** The object `--fields` reads from; defaults to the raw item. */
    fieldSource?: ((item: Json) => Json) | undefined;
    aggregates?: Json | undefined;
    /** Set when the stackit CLI capped the list: no total is claimed. */
    cap?: string | undefined;
    emptyText: string;
    emptyHelp: string[];
    /** Help lines after a non-empty list (after the `--limit` hint). */
    help: string[];
    /** Extra arguments to repeat in the `--limit` hint, already shell-quoted, e.g. ` 'my zone'`. */
    moreArgs?: string;
    carry: string;
    /** Lines before the count, e.g. the current project of `project list`. */
    header?: Json | undefined;
}

function withFields(view: ListView): (item: Json) => Json {
    const { fields } = view.options;
    if (fields.length === 0) return view.row;
    return (item) => {
        const source = view.fieldSource ? view.fieldSource(item) : item;
        return { ...view.row(item), ...Object.fromEntries(fields.map((f) => [f, truncateDeep(source[f] ?? null)])) };
    };
}

export function renderList(view: ListView): string {
    if (view.items.length === 0) {
        return out(
            view.header ? block(view.header) : "",
            block({ [view.plural]: view.emptyText }),
            helpBlock(view.emptyHelp),
        );
    }
    const { limit, full, fields } = view.options;
    const shown = view.items.slice(0, limit);
    const total = view.items.length;
    const help: string[] = [];
    let count: number | string = view.cap === undefined ? countLine(shown.length, total) : shown.length;
    if (shown.length < total) {
        if (limit >= MAX_LIMIT) {
            count = `list capped at ${MAX_LIMIT} of ${total}`;
        } else {
            const next = Math.min(total, MAX_LIMIT);
            const what = next === total && view.cap === undefined ? `all ${total}` : `the first ${next}`;
            const keep = full ? " --full" : fields.length > 0 ? ` --fields ${shellQuote(fields.join(","))}` : "";
            help.push(
                `Run \`stackit-axi ${view.cmd} list${view.moreArgs ?? ""} --limit ${next}${keep}${view.carry}\` for ${what}`,
            );
        }
    }
    help.push(...view.help);
    return out(
        block({
            ...(view.header ?? {}),
            count,
            ...(view.cap === undefined ? {} : { cap: view.cap }),
            ...(view.aggregates ?? {}),
            [view.plural]: shown.map(full ? view.fullRow : withFields(view)),
        }),
        helpBlock(help),
    );
}

export async function fetchList(
    def: ResourceDef,
    context: ResolvedContext,
    project: string,
    timeoutMs?: number,
): Promise<Json[]> {
    const value = await runStackit({
        command: def.listCommand,
        project,
        region: context.region,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        failure: { service: def.service },
    });
    return sortItems(listItems(value), def.sortKey, def.id);
}

function capNote(def: ResourceDef): string {
    return `the stackit CLI returns at most ${def.cliCap} ${def.service} ${def.plural}; more may exist`;
}

export async function listResource(def: ResourceDef, args: readonly string[]): Promise<string> {
    const command = `stackit-axi ${def.cmd} list`;
    const parsed = parseArgs(args, LIST_FLAGS, command);
    expectPositionals(parsed, 0, 0, command);
    const options = listOptions(parsed, def.fields, command);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const items = await fetchList(def, context, project);
    return renderList({
        cmd: def.cmd,
        plural: def.plural,
        items,
        options,
        row: def.row,
        fullRow: def.full ?? fullObject,
        fieldSource: def.fieldSource,
        aggregates: items.length > 0 ? def.summarize?.(items).fields : undefined,
        cap: isCapped(def, items) ? capNote(def) : undefined,
        emptyText: `0 ${def.plural} in ${scope(context)}`,
        emptyHelp: ["Run `stackit-axi context` to check which project and region are in use"],
        help: [`Run \`stackit-axi ${def.cmd} show ${def.refLabel}${context.carry}\` for details`],
        carry: context.carry,
    });
}

async function describe(def: ResourceDef, ref: string, context: ResolvedContext, project: string): Promise<Json> {
    const value = await runStackit({
        command: def.describeCommand,
        positionals: [ref],
        project,
        region: context.region,
        failure: {
            service: def.service,
            target: `${def.noun} '${ref}'`,
            listCommand: `stackit-axi ${def.cmd} list${context.carry}`,
        },
    });
    const item = unwrap(value, def.wrappers);
    if (Object.keys(item).length === 0) {
        throw axiError(`${def.noun} '${ref}' not found in ${scope(context)}`, "NOT_FOUND", [
            `Run \`stackit-axi ${def.cmd} list${context.carry}\` to see what exists`,
        ]);
    }
    return item;
}

/** The single list item a name refers to; NOT_FOUND for none, a usage error listing the IDs for several. */
export function matchOne(
    def: MatchDef,
    items: readonly Json[],
    ref: string,
    context: ResolvedContext,
    notFound = `${def.noun} '${ref}' not found in ${scope(context)}`,
    extraHelp: readonly string[] = [],
): Json {
    const matches = items.filter((item) => (def.matches ? def.matches(item, ref) : str(item["name"]) === ref));
    const [match] = matches;
    if (match === undefined) {
        throw axiError(notFound, "NOT_FOUND", [
            `Run \`stackit-axi ${def.cmd} list${context.carry}\` to see what exists`,
            ...extraHelp,
        ]);
    }
    if (matches.length > 1) {
        const id = def.id ?? idOf;
        throw usageError(`${matches.length} ${def.plural} match '${ref}' - use an ID`, [
            ...matches
                .slice(0, 10)
                .map((m) => `Run \`stackit-axi ${def.cmd} show ${shellQuote(id(m))}${context.carry}\``),
        ]);
    }
    return match;
}

/** One item by ID (describe directly) or by exact name (list, then describe the single match). */
export async function findOne(def: ResourceDef, ref: string, context: ResolvedContext, project: string): Promise<Json> {
    assertRef(def.noun, ref);
    if (def.ref === "name" || isUuid(ref)) return describe(def, ref, context, project);
    if (def.ref === "id") {
        throw usageError(`invalid ${def.noun} ID '${ref}' - expected a UUID`, [
            `Run \`stackit-axi ${def.cmd} list${context.carry}\` to find the ID`,
        ]);
    }
    const items = await fetchList(def, context, project);
    const extraHelp = isCapped(def, items)
        ? [
              `Use the ${def.noun.split(" ").pop()} ID: the stackit CLI lists at most ${def.cliCap} ${def.plural}, so a name lookup may miss it`,
          ]
        : [];
    const match = matchOne(def, items, ref, context, undefined, extraHelp);
    return describe(def, idOf(match), context, project);
}

export async function showResource(def: ResourceDef, args: readonly string[]): Promise<string> {
    const command = `stackit-axi ${def.cmd} show`;
    const usage = `${command} ${def.refLabel}`;
    const parsed = parseArgs(args, SHOW_FLAGS, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, usage);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const item = await findOne(def, ref, context, project);
    if (bool(parsed, "--full"))
        return out(block((def.full ?? fullObject)(item)), helpBlock(def.showHelp?.(item, context) ?? []));
    const detail = def.detail(item);
    const help = def.showHelp?.(item, context) ?? [];
    if (hasLongString(detail)) {
        help.push(
            `Run \`stackit-axi ${def.cmd} show ${shellQuote(ref)}${context.carry} --full\` for untruncated values`,
        );
    }
    return out(block(obj(truncateDeep(detail))), helpBlock(help));
}

/** A write subcommand: receives the arguments after its name. */
export type WriteHandler = (args: string[]) => Promise<string>;

/** `list` and `show` for one resource definition, plus its write subcommands. */
export function resourceCommand(
    def: ResourceDef,
    writes: Readonly<Record<string, WriteHandler>> = {},
): (args: string[]) => Promise<string> {
    return async (args) => {
        const [sub, ...rest] = args;
        if (sub === "list") return listResource(def, rest);
        if (sub === "show") return showResource(def, rest);
        const write = sub !== undefined && Object.hasOwn(writes, sub) ? writes[sub] : undefined;
        if (write) return write(rest);
        throw usageError(sub ? `unknown ${def.cmd} subcommand '${sub}'` : `missing ${def.cmd} subcommand`, [
            `subcommands: ${[`list, show ${def.refLabel}`, ...Object.keys(writes)].join(", ")}`,
            `Run \`stackit-axi ${def.cmd} --help\``,
        ]);
    };
}

export const LIST_FLAGS_HELP =
    "--limit <1-1000> (default 50), --full (complete objects), --fields <a,b,...> (add top-level fields to each row; not with --full), --project <project-id>, --region <region>";
const SHOW_FLAGS_HELP = "--full (complete object), --project <project-id>, --region <region>";

/** The write part of a resource's help page, appended to the list/show sections. */
export interface WriteHelp {
    /** Subcommand entries, e.g. "stop <id|name>". */
    subcommands: readonly string[];
    /** `[label, text]` pairs, rendered as `flags{<label>}:` blocks. */
    flags: readonly (readonly [string, string])[];
    notes: readonly string[];
    examples: readonly string[];
}

export function resourceHelp(
    cmd: string,
    ref: string,
    note: string,
    fields: readonly string[],
    examples: readonly string[],
    writes?: WriteHelp,
): string {
    const subcommands = [`list, show ${ref}`, ...(writes?.subcommands ?? [])];
    const writeFlags = (writes?.flags ?? []).map(([label, text]) => `flags{${label}}:\n  ${text}\n`).join("");
    const notes = [note, `--fields for list: ${fields.join(", ")}`, ...(writes?.notes ?? [])];
    const allExamples = [...examples, ...(writes?.examples ?? [])];
    return `usage: stackit-axi ${cmd} <subcommand> [args] [flags]
subcommands[${2 + (writes?.subcommands.length ?? 0)}]:
  ${subcommands.join(", ")}
flags{list}:
  ${LIST_FLAGS_HELP}
flags{show}:
  ${SHOW_FLAGS_HELP}
${writeFlags}notes:
${notes.map((n) => `  ${n}`).join("\n")}
examples[${allExamples.length}]:
${allExamples.map((e) => `  ${e}`).join("\n")}
`;
}
