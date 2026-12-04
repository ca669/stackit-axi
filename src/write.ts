// Shared helpers for every write command; preview, wait and rerun wording adapted from hetzner-axi (MIT).
import { bool, flag, type FlagSpec, intFlag, type ParsedArgs } from "./args.js";
import type { ResolvedContext } from "./context.js";
import { axiError, usageError } from "./errors.js";
import { block, helpBlock, type Json, obj, out, shellQuote, str } from "./render.js";
import { type CallSpec, looksLikeFlag, refuseInReadOnlyMode, runStackit, runStackitRaw } from "./stackit.js";

export const CONFIRM_FLAG: FlagSpec = { name: "--confirm", boolean: true };
export const WAIT_FLAGS: readonly FlagSpec[] = [{ name: "--no-wait", boolean: true }, { name: "--wait" }];
export const LABEL_FLAG: FlagSpec = { name: "--label", repeatable: true };
export const DEFAULT_WAIT_SECONDS = 600;
/** The SDK wait handlers behind the stackit CLI give up after 20-30 minutes. */
export const MAX_WAIT_SECONDS = 1200;
/** Extra process time for the stackit CLI's own calls before and around the wait. */
const WAIT_MARGIN_MS = 30_000;

/** How long to wait for the action: 0 with `--no-wait`, else `--wait` (1-1200, default 600). */
export function waitSeconds(parsed: ParsedArgs): number {
    const noWait = bool(parsed, "--no-wait");
    if (noWait && flag(parsed, "--wait") !== undefined) throw usageError("--wait and --no-wait cannot be combined");
    if (noWait) return 0;
    return intFlag(parsed, "--wait", DEFAULT_WAIT_SECONDS, { min: 1, max: MAX_WAIT_SECONDS });
}

/** The literal `--async=false` overrides a CLI config that sets async=true. */
export function waitSwitches(seconds: number): string[] {
    return seconds === 0 ? ["--async"] : ["--async=false"];
}

/** The process timeout of a waiting call; a call that does not wait keeps the default 60 s. */
export function timeoutOption(seconds: number): { timeoutMs?: number; waitSeconds?: number } {
    return seconds === 0 ? {} : { timeoutMs: seconds * 1000 + WAIT_MARGIN_MS, waitSeconds: seconds };
}

export function waitTimeoutHelp(checkCommand: string): string[] {
    return ["StackIT may still be working on it", `Run \`${checkCommand}\` to check the state`];
}

export function waitText(action: string, seconds: number): string {
    return seconds === 0 ? `${action} requested (not waited)` : `${action} done`;
}

/** The result text of a finished wait, or the same text marked as not waited. */
export function waitedText(doneText: string, seconds: number): string {
    return seconds === 0 ? `${doneText} (not waited)` : doneText;
}

/** "name (id)", or just the ID for an unnamed resource. */
export function named(name: string, id: string): string {
    return name === "" ? id : `${name} (${id})`;
}

/** `stackit-axi <cmd> show <id>` with the `--project`/`--region` the user passed. */
export function showCommand(cmd: string, id: string, context: Pick<ResolvedContext, "carry">): string {
    return `stackit-axi ${cmd} show ${shellQuote(id)}${context.carry}`;
}

/** The help line that runs `showCommand`. */
export function showHint(cmd: string, id: string, context: Pick<ResolvedContext, "carry">): string {
    return `Run \`${showCommand(cmd, id, context)}\``;
}

/** The CONFLICT help: the show command to see the current state. */
export function currentStateHelp(cmd: string, id: string, context: Pick<ResolvedContext, "carry">): string[] {
    return [`${showHint(cmd, id, context)} to see the current state`];
}

/** A user value that reaches the stackit CLI as an argument: one starting with `-` would be read as a flag. */
export function passable(flagName: string, value: string): string {
    if (looksLikeFlag(value)) throw usageError(`${flagName} may not start with '-'`);
    return value;
}

/** An optional flag's value, checked with `passable`; undefined when the flag is absent. */
export function optionalPassable(parsed: ParsedArgs, name: string): string | undefined {
    const value = flag(parsed, name);
    return value === undefined ? undefined : passable(name, value);
}

/**
 * The invocation as a pasteable hint: every token quoted, `--confirm` and `--` dropped (previews
 * append `--confirm`), the i-th positional replaced by `positionals[i]` when given (the resolved ID)
 * and the value of each flag in `flagValues` replaced (e.g. `--server` by the resolved server ID).
 */
export function rerunCommand(
    command: string,
    args: readonly string[],
    specs: readonly FlagSpec[],
    positionals: readonly string[] = [],
    flagValues: Readonly<Record<string, string>> = {},
): string {
    const byName = new Map(specs.map((spec) => [spec.name, spec]));
    const kept: string[] = [];
    let index = 0;
    const positional = (token: string): void => {
        kept.push(positionals[index] ?? token);
        index++;
    };
    for (let i = 0; i < args.length; i++) {
        const token = args[i] ?? "";
        if (token === "--") {
            for (const rest of args.slice(i + 1)) positional(rest);
            break;
        }
        if (token === "-" || !token.startsWith("-")) {
            positional(token);
            continue;
        }
        const eq = token.indexOf("=");
        const name = eq === -1 ? token : token.slice(0, eq);
        if (name === CONFIRM_FLAG.name) continue;
        const replacement = Object.hasOwn(flagValues, name) ? flagValues[name] : undefined;
        kept.push(eq === -1 || replacement === undefined ? token : `${name}=${replacement}`);
        const spec = byName.get(name);
        if (spec !== undefined && spec.boolean !== true && eq === -1 && i + 1 < args.length) {
            kept.push(replacement ?? args[i + 1] ?? "");
            i++;
        }
    }
    return [command, ...kept.map(shellQuote)].join(" ");
}

/**
 * ` --project <id>` / ` --region <r>` for each value the user did not pass as a flag: appended to a
 * command that already carries the user's flags, it runs against exactly the resolved project and region.
 */
export function pinned(context: ResolvedContext, project: string): string {
    return [
        ...(context.projectSource === "flag" ? [] : [` --project ${shellQuote(project)}`]),
        ...(context.regionSource === "flag" ? [] : [` --region ${shellQuote(context.region)}`]),
    ].join("");
}

/**
 * The preview of a write (`command` is the stackit-axi command, refused first in read-only mode):
 * project and region first, then `what`. The rerun hint pins the project and region that were
 * previewed unless the user passed them, so `--confirm` cannot hit another one.
 */
export function preview(
    context: ResolvedContext,
    project: string,
    command: string,
    what: Json,
    rerun: string,
    extraHelp: readonly string[] = [],
): string {
    refuseInReadOnlyMode(command);
    return out(
        block({
            preview: {
                project: named(context.projectName ?? "", project),
                region: context.region,
                ...what,
                result: "NOT executed - add --confirm",
            },
        }),
        helpBlock([`Run \`${rerun}${pinned(context, project)} --confirm\` to execute`, ...extraHelp]),
    );
}

const MANAGED_NAME_PREFIXES = ["shoot--", "pv-shoot--", "k8s-svc-", "loadbalancer/"];
const MANAGED_LABEL_KEYS = ["stackit.cloud/managed-by", "lb.stackit.cloud", "cinder.csi.openstack.org/cluster"];
const MANAGED_LABEL_PREFIX = "kubernetes.io-cluster-";

/** A label key that marks a resource as created by an SKE cluster or a load balancer. */
function isManagedLabelKey(key: string): boolean {
    return MANAGED_LABEL_KEYS.includes(key) || key.startsWith(MANAGED_LABEL_PREFIX);
}

/** Created and owned by an SKE cluster or a load balancer, by its name or its labels. */
export function isManaged(item: Json): boolean {
    const name = str(item["name"]);
    if (MANAGED_NAME_PREFIXES.some((prefix) => name.startsWith(prefix))) return true;
    return Object.keys(obj(item["labels"])).some(isManagedLabelKey);
}

export function assertUnmanaged(noun: string, item: Json): void {
    if (!isManaged(item)) return;
    const name = str(item["name"]);
    const ip = str(item["ip"]);
    const id = str(item["id"]);
    const label = name !== "" ? `'${name}' (${id})` : ip !== "" ? `${ip} (${id})` : id;
    throw axiError(
        `${noun} ${label} is managed by StackIT (an SKE cluster or a load balancer); stackit-axi does not change it`,
        "MANAGED_RESOURCE",
        ["Change it through the SKE cluster or the Kubernetes object that owns it"],
    );
}

export interface WriteOptions {
    /** The command prints plain text on stdout even with `-o json`; it is not parsed. */
    ignoreOutput?: boolean;
}

/** Runs one write command path; the only place that sets `confirmed`. */
export async function runWrite(spec: CallSpec, options: WriteOptions = {}): Promise<unknown> {
    const confirmed: CallSpec = { ...spec, confirmed: true, failure: { ...spec.failure, write: true } };
    if (options.ignoreOutput !== true) return runStackit(confirmed);
    await runStackitRaw(confirmed);
    return undefined;
}

const LABEL_KEY = /^[A-Za-z0-9]([A-Za-z0-9._/-]{0,61}[A-Za-z0-9])?$/;

/** `--label key=value` values as one object; a repeated key keeps the last value. */
export function parseLabels(values: readonly string[]): Record<string, string> {
    const labels: Record<string, string> = {};
    for (const raw of values) {
        const eq = raw.indexOf("=");
        if (eq === -1) throw usageError(`invalid label '${raw}' - expected key=value`);
        const key = raw.slice(0, eq);
        const value = raw.slice(eq + 1);
        // The stackit CLI parses --labels as CSV.
        if (/[,"\r\n]/.test(raw)) throw usageError(`label '${raw}' may not contain ',', '"' or a line break`);
        if (!LABEL_KEY.test(key)) throw usageError(`invalid label key '${key}'`);
        if (isManagedLabelKey(key)) throw usageError(`label key '${key}' is reserved for resources managed by StackIT`);
        labels[key] = value;
    }
    return labels;
}

/** The single `--labels` value (`k=v,k2=v2`), or undefined for no labels. */
export function labelsArg(labels: Record<string, string>): string | undefined {
    const entries = Object.entries(labels);
    return entries.length === 0 ? undefined : entries.map(([key, value]) => `${key}=${value}`).join(",");
}
