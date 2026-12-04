import { isIPv6 } from "node:net";
import { bool, expectPositionals, flag, flags, type FlagSpec, intFlag, parseArgs, type ParsedArgs } from "../args.js";
import { CONTEXT_FLAGS, contextFlags, requireProject, resolveContext, type ResolvedContext } from "../context.js";
import { axiError, type AxiError, usageError } from "../errors.js";
import { ipv6Bytes, ipv6Text } from "../ip.js";
import { arr, block, helpBlock, type Json, num, obj, orDash, out, shellQuote, str } from "../render.js";
import {
    assertRef,
    fetchList,
    findOne,
    idOf,
    LIST_FLAGS_HELP,
    listItems,
    matchOne,
    type WriteHandler,
} from "../resources.js";
import { runStackit } from "../stackit.js";
import { isUuid } from "../validate.js";
import {
    CONFIRM_FLAG,
    passable,
    preview,
    rerunCommand,
    runWrite,
    timeoutOption,
    WAIT_FLAGS,
    waitedText,
    waitSeconds,
    waitSwitches,
    waitText,
    waitTimeoutHelp,
} from "../write.js";
import { dnsCommand, DNS_ZONE, dnsKey, RECORD_FIELDS, ZONE_FIELDS } from "./dns.js";

const RECORD_TYPES = [
    "A",
    "AAAA",
    "ALIAS",
    "CAA",
    "CNAME",
    "DNAME",
    "DS",
    "HTTPS",
    "LOC",
    "MX",
    "NAPTR",
    "NS",
    "PTR",
    "SRV",
    "SSHFP",
    "SVCB",
    "TLSA",
    "TXT",
    "URI",
];
const MANAGED_AT_APEX = ["SOA", "NS"];
const RELATIVE_NAME = /^[^\s.-][^\s]*$/;
/** RFC 1035 limits one TXT string to 255 bytes; the stackit CLI splits longer values into quoted chunks. */
const TXT_STRING_MAX = 255;
/** The stackit CLI refuses a TXT value over this many bytes. */
const TXT_VALUE_MAX = 4049;
const MIN_TTL = 60;
const MAX_TTL = 2147483647;

const RECORD_FLAG: FlagSpec = { name: "--record", repeatable: true };
const TTL_FLAG: FlagSpec = { name: "--ttl" };
const COMMENT_FLAG: FlagSpec = { name: "--comment" };

interface Zone {
    id: string;
    /** The zone's DNS name without the trailing dot, as stored. */
    dnsName: string;
    defaultTtl: number | undefined;
}

interface Target {
    zone: Zone;
    /** The name as the API wants it: the relative part, or the zone DNS name for the apex. */
    apiName: string;
    /** Fully qualified, with a trailing dot. */
    fqdn: string;
    type: string;
}

interface RecordSet {
    id: string;
    values: string[];
    ttl: number | undefined;
    comment: string;
}

/** The zone by ID (describe) or by name / DNS name (list, then the single match), like `dns record list`. */
async function resolveZone(ref: string, context: ResolvedContext, project: string): Promise<Zone> {
    assertRef("DNS zone", ref);
    const item = isUuid(ref)
        ? await findOne(DNS_ZONE, ref, context, project)
        : matchOne(DNS_ZONE, await fetchList(DNS_ZONE, context, project), ref, context);
    return {
        id: idOf(item),
        dnsName: str(item["dnsName"]).replace(/\.$/, ""),
        defaultTtl: num(item["defaultTTL"]),
    };
}

/** A relative record name, as given or taken from a fully qualified name. */
function relativeName(name: string, relative: string): string {
    if (!RELATIVE_NAME.test(relative)) {
        throw usageError(`invalid record name '${name}'`, [
            "Use a relative name (www), @ for the zone apex, or a fully qualified name inside the zone",
        ]);
    }
    return relative;
}

/** `@`, the zone DNS name, `<rel>.<zone>` or a relative name, as the API name and the FQDN. */
function resolveName(name: string, zone: Zone): { apiName: string; fqdn: string } {
    const apex = { apiName: zone.dnsName, fqdn: `${zone.dnsName}.` };
    const key = dnsKey(name);
    const zoneKey = dnsKey(zone.dnsName);
    if (name === "@" || key === zoneKey) return apex;
    const suffix = `.${zoneKey}`;
    if (key.endsWith(suffix) && key.length > suffix.length) {
        const relative = relativeName(name, name.replace(/\.$/, "").slice(0, -suffix.length));
        return { apiName: relative, fqdn: `${relative}.${zone.dnsName}.` };
    }
    if (name.endsWith(".")) throw usageError(`${name} is not in zone ${zone.dnsName}`);
    const relative = relativeName(name, name);
    return { apiName: relative, fqdn: `${relative}.${zone.dnsName}.` };
}

function parseType(raw: string): string {
    const type = raw.toUpperCase();
    if (!RECORD_TYPES.includes(type) && !MANAGED_AT_APEX.includes(type)) {
        throw usageError(`unsupported record type '${raw}'`, [`supported types: ${RECORD_TYPES.join(", ")}`]);
    }
    return type;
}

/** One or more double-quoted strings separated by whitespace: `"chunk1" "chunk2"`. */
const TXT_STRINGS = /^"(?:[^"\\]|\\.)*"(?:\s+"(?:[^"\\]|\\.)*")*$/;
const TXT_STRING = /"((?:[^"\\]|\\.)*)"/g;
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
    a: "\x07",
    b: "\b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
};

const TXT_ESCAPE = /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[0-7]{3}|[\s\S])|[^\\]+/g;

/**
 * The bytes of one quoted TXT string without its Go escapes (`%q`, as the stackit CLI writes the
 * chunks): `\xNN` and `\NNN` are one byte, `\u` and `\U` the UTF-8 of a code point.
 * Undefined for a code point that is out of range.
 */
function unescapeTxtBytes(text: string): Buffer | undefined {
    const parts: Buffer[] = [];
    for (const match of text.matchAll(TXT_ESCAPE)) {
        const code = match[1];
        if (code === undefined) {
            parts.push(Buffer.from(match[0], "utf8"));
        } else if (code.startsWith("x") || /^[0-7]{3}$/.test(code)) {
            const byte = code.startsWith("x") ? parseInt(code.slice(1), 16) : parseInt(code, 8);
            if (byte > 0xff) return undefined;
            parts.push(Buffer.from([byte]));
        } else if (/^[uU]/.test(code)) {
            const point = parseInt(code.slice(1), 16);
            if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return undefined;
            parts.push(Buffer.from(String.fromCodePoint(point), "utf8"));
        } else {
            parts.push(Buffer.from(SIMPLE_ESCAPES[code] ?? code, "utf8"));
        }
    }
    return Buffer.concat(parts);
}

/**
 * The text of a TXT value in quoted form: the pieces' bytes joined, then decoded once (the CLI
 * may split a multi-byte character across two pieces). Undefined for any other value.
 */
function txtText(value: string): string | undefined {
    if (!TXT_STRINGS.test(value)) return undefined;
    const pieces: Buffer[] = [];
    for (const match of value.matchAll(TXT_STRING)) {
        const bytes = unescapeTxtBytes(match[1] ?? "");
        if (bytes === undefined) return undefined;
        pieces.push(bytes);
    }
    try {
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(pieces));
    } catch {
        return undefined;
    }
}

const byteLength = (value: string): number => Buffer.byteLength(value, "utf8");

/** A DNS name for comparing: lower case, one trailing dot ignored. */
function dnsTarget(name: string): string {
    const lower = name.trim().toLowerCase();
    return lower.endsWith(".") ? lower.slice(0, -1) : lower;
}

const NAME_TYPES = ["CNAME", "ALIAS", "DNAME", "NS", "PTR"];
const TARGET_LAST_TYPES = ["MX", "SRV"];

/** Values compare in one form: TXT as its text, AAAA canonical, names without case and trailing dot. */
function normalize(type: string, value: string): string {
    if (type === "TXT") return txtText(value) ?? value;
    const trimmed = value.trim();
    if (type === "AAAA") return isIPv6(trimmed) && !trimmed.includes("%") ? ipv6Text(ipv6Bytes(trimmed)) : trimmed;
    if (NAME_TYPES.includes(type)) return dnsTarget(trimmed);
    if (TARGET_LAST_TYPES.includes(type)) {
        const tokens = trimmed.split(/\s+/);
        return [...tokens.slice(0, -1), dnsTarget(tokens.at(-1) ?? "")].join(" ");
    }
    return value;
}

/**
 * A stored TXT value the stackit CLI would change when it is sent back: it splits values over
 * 255 bytes into quoted chunks, which double-quotes a value already in multi-string form.
 */
function unsafeToResend(type: string, value: string): boolean {
    return type === "TXT" && byteLength(value) > TXT_STRING_MAX;
}

function longTxtError(label: string): AxiError {
    return usageError(
        `${label} holds a TXT value over ${TXT_STRING_MAX} bytes; update it with all values given as unquoted text, or delete the whole record set`,
    );
}

/** A TXT `--record` the stackit CLI would corrupt or refuse, checked before any StackIT call. */
function assertTxtValues(type: string, values: readonly string[]): void {
    if (type !== "TXT") return;
    for (const value of values) {
        const bytes = byteLength(value);
        if (bytes > TXT_VALUE_MAX) {
            throw usageError(`TXT value of ${bytes} bytes is over the stackit CLI limit of ${TXT_VALUE_MAX} bytes`);
        }
        if (bytes > TXT_STRING_MAX && TXT_STRINGS.test(value)) {
            throw usageError(
                `TXT value in quoted form over ${TXT_STRING_MAX} bytes; give the text unquoted - the stackit CLI splits it into ${TXT_STRING_MAX}-byte strings`,
            );
        }
    }
}

function sameValues(type: string, a: readonly string[], b: readonly string[]): boolean {
    const left = new Set(a.map((v) => normalize(type, v)));
    const right = new Set(b.map((v) => normalize(type, v)));
    return left.size === right.size && [...left].every((v) => right.has(v));
}

/** `--record` values trimmed and de-duplicated; a CNAME takes exactly one. */
function recordValues(parsed: ParsedArgs, type: string): string[] {
    const values = [...new Set(flags(parsed, "--record").map((v) => v.trim()))];
    if (type === "CNAME" && values.length > 1) throw usageError("a CNAME record set takes exactly one --record value");
    return values;
}

/** A value for the stackit CLI's CSV-parsed `--record` flag: quoted when it holds `,`, `"`, CR or LF. */
export function csvValue(value: string): string {
    return /[,"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function ttlFlag(parsed: ParsedArgs): number | undefined {
    return flag(parsed, "--ttl") === undefined
        ? undefined
        : intFlag(parsed, "--ttl", MIN_TTL, { min: MIN_TTL, max: MAX_TTL });
}

/** `--record` and `--comment` values as the stackit CLI receives them, checked before any StackIT call. */
function assertPassableValues(values: readonly string[], comment: string | undefined): void {
    for (const value of values) passable("--record", csvValue(value));
    if (comment !== undefined) passable("--comment", comment);
}

/** `type` comes from `parseType`; only SOA is accepted there without being a writable type. */
async function resolveTarget(
    zoneRef: string,
    name: string,
    type: string,
    context: ResolvedContext,
    project: string,
): Promise<Target> {
    const zone = await resolveZone(zoneRef, context, project);
    const { apiName, fqdn } = resolveName(name, zone);
    if (apiName === zone.dnsName && MANAGED_AT_APEX.includes(type)) {
        throw usageError(`${type} at the zone apex is managed by StackIT DNS`);
    }
    if (type === "SOA") throw usageError("SOA records exist only at the zone apex, where StackIT DNS manages them");
    return { zone, apiName, fqdn, type };
}

const GONE_STATES: readonly string[] = ["DELETE_SUCCEEDED", "DELETING", "DELETE_PENDING"];
const EXTERNAL_DNS_OWNERSHIP = /heritage=external-dns/i;

function contents(item: Json): string[] {
    return arr(item["records"])
        .map((r) => str(obj(r)["content"]))
        .filter((v) => v !== "");
}

/**
 * Refuses a record set that external-dns owns: its ownership TXT record set sits at the same
 * name or at `<type>-<name>` (the newer naming); a TXT target can be that record itself.
 */
function assertNotExternalDns(sets: readonly Json[], target: Target): void {
    const names = [target.fqdn, `${target.type.toLowerCase()}-${target.fqdn}`].map((n) => n.toLowerCase());
    const owner = sets.find(
        (item) =>
            names.includes(str(item["name"]).toLowerCase()) &&
            str(item["type"]).toUpperCase() === "TXT" &&
            contents(item).some((content) => EXTERNAL_DNS_OWNERSHIP.test(content)),
    );
    if (owner === undefined) return;
    throw axiError(
        `${target.fqdn} ${target.type} is managed by external-dns (ownership record ${str(owner["name"])} TXT); stackit-axi does not change it`,
        "MANAGED_RESOURCE",
        ["Change the Kubernetes object (Ingress, Service or DNSEndpoint) that external-dns syncs"],
    );
}

/** The target's record set, after refusing one that external-dns owns. */
async function findRecordSet(
    target: Target,
    context: ResolvedContext,
    project: string,
): Promise<RecordSet | undefined> {
    const value = await runStackit({
        command: "dns record-set list",
        flags: { "--zone-id": target.zone.id },
        project,
        region: context.region,
        failure: {
            service: "DNS",
            target: `DNS zone '${target.zone.id}'`,
            listCommand: `stackit-axi dns zone list${context.carry}`,
        },
    });
    // A record set that is deleted or being deleted counts as absent; after DELETE_FAILED it still exists.
    const sets = listItems(value).filter((r) => !GONE_STATES.includes(str(r["state"]).toUpperCase()));
    assertNotExternalDns(sets, target);
    const item = sets.find(
        (r) =>
            str(r["name"]).toLowerCase() === target.fqdn.toLowerCase() && str(r["type"]).toUpperCase() === target.type,
    );
    if (item === undefined) return undefined;
    return { id: idOf(item), values: contents(item), ttl: num(item["ttl"]), comment: str(item["comment"]) };
}

const list = (values: readonly string[]): string => values.join(" | ");

function listCommand(target: Target, context: ResolvedContext): string {
    return `stackit-axi dns record list ${shellQuote(target.zone.dnsName)}${context.carry}`;
}

/** The record's values as a pasteable `--record` list. */
function recordArgs(values: readonly string[]): string {
    return values.length === 0 ? "--record <value>" : values.map((v) => `--record ${shellQuote(v)}`).join(" ");
}

function writeFlags(
    values: readonly string[],
    ttl: number | undefined,
    comment: string | undefined,
): Record<string, string | string[]> {
    return {
        ...(values.length === 0 ? {} : { "--record": values.map(csvValue) }),
        ...(ttl === undefined ? {} : { "--ttl": String(ttl) }),
        ...(comment === undefined ? {} : { "--comment": comment }),
    };
}

async function recordCreate(args: string[]): Promise<string> {
    const command = "stackit-axi dns record create";
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG, ...WAIT_FLAGS, RECORD_FLAG, TTL_FLAG, COMMENT_FLAG];
    const parsed = parseArgs(args, specs, command);
    const [zoneRef = "", name = "", rawType = ""] = expectPositionals(
        parsed,
        3,
        3,
        `${command} <zone> <name> <TYPE> --record <value>... [--ttl <seconds>] [--comment <text>] [--confirm]`,
    );
    passable("record name", name);
    const seconds = waitSeconds(parsed);
    const type = parseType(rawType);
    const values = recordValues(parsed, type);
    if (values.length === 0)
        throw usageError("--record is required", [`usage: ${command} <zone> <name> <TYPE> --record <value>...`]);
    const ttl = ttlFlag(parsed);
    const comment = flag(parsed, "--comment");
    assertPassableValues(values, comment);
    assertTxtValues(type, values);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const target = await resolveTarget(zoneRef, name, type, context, project);
    const label = `${target.fqdn} ${target.type}`;
    const existing = await findRecordSet(target, context, project);
    const listHelp = `Run \`${listCommand(target, context)}\``;
    if (existing !== undefined) {
        const same =
            sameValues(type, existing.values, values) &&
            (ttl === undefined || ttl === existing.ttl) &&
            (comment === undefined || comment === existing.comment);
        if (same) {
            return out(
                block({ record: label, values: list(existing.values), result: "already exists (no-op)" }),
                helpBlock([listHelp]),
            );
        }
        const update = [
            "stackit-axi dns record update",
            shellQuote(target.zone.dnsName),
            shellQuote(name),
            target.type,
            recordArgs(values),
            ...(ttl === undefined ? [] : [`--ttl ${ttl}`]),
            ...(comment === undefined ? [] : [`--comment ${shellQuote(comment)}`]),
        ].join(" ");
        throw usageError(`${label} already exists with ${list(existing.values)}`, [
            `Run \`${update}${context.carry}\` to change it`,
        ]);
    }
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                record: label,
                values: list(values),
                ttl: ttl ?? `zone default (${target.zone.defaultTtl ?? "-"})`,
                ...(comment === undefined ? {} : { comment }),
                effect: "creates the record set",
            },
            rerunCommand(command, args, specs, [target.zone.id]),
        );
    }
    const created = await runWrite({
        command: "dns record-set create",
        flags: {
            "--zone-id": target.zone.id,
            "--name": target.apiName,
            "--type": target.type,
            ...writeFlags(values, ttl, comment),
        },
        switches: ["--assume-yes", ...waitSwitches(seconds)],
        project,
        region: context.region,
        ...timeoutOption(seconds),
        failure: {
            service: "DNS",
            target: `DNS zone '${target.zone.id}'`,
            listCommand: `stackit-axi dns zone list${context.carry}`,
            timeoutHelp: waitTimeoutHelp(listCommand(target, context)),
            conflictHelp: [listHelp],
        },
    });
    const id = str(obj(obj(created)["rrset"])["id"]);
    return out(block({ record: label, id: orDash(id), result: waitText("create", seconds) }), helpBlock([listHelp]));
}

async function recordUpdate(args: string[]): Promise<string> {
    const command = "stackit-axi dns record update";
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG, ...WAIT_FLAGS, RECORD_FLAG, TTL_FLAG, COMMENT_FLAG];
    const parsed = parseArgs(args, specs, command);
    const [zoneRef = "", name = "", rawType = ""] = expectPositionals(
        parsed,
        3,
        3,
        `${command} <zone> <name> <TYPE> [--record <value>...] [--ttl <seconds>] [--comment <text>] [--confirm]`,
    );
    passable("record name", name);
    const seconds = waitSeconds(parsed);
    const type = parseType(rawType);
    const values = recordValues(parsed, type);
    const ttl = ttlFlag(parsed);
    const comment = flag(parsed, "--comment");
    if (values.length === 0 && ttl === undefined && comment === undefined) {
        throw usageError("nothing to change - give at least one of --record, --ttl, --comment", [
            `Run \`${command} --help\``,
        ]);
    }
    assertPassableValues(values, comment);
    assertTxtValues(type, values);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const target = await resolveTarget(zoneRef, name, type, context, project);
    const label = `${target.fqdn} ${target.type}`;
    const existing = await findRecordSet(target, context, project);
    if (existing === undefined) {
        throw axiError(`record set ${label} not found in zone ${target.zone.dnsName}`, "NOT_FOUND", [
            `Run \`stackit-axi dns record create ${shellQuote(target.zone.dnsName)} ${shellQuote(name)} ${target.type} ${recordArgs(values)}${context.carry}\` to create it`,
            `Run \`${listCommand(target, context)}\``,
        ]);
    }
    // A stored long TXT value copied back as given would be split again by the stackit CLI.
    if (values.some((v) => existing.values.includes(v) && unsafeToResend(type, v))) throw longTxtError(label);
    const valuesChanged = values.length > 0 && !sameValues(type, existing.values, values);
    const ttlChanged = ttl !== undefined && ttl !== existing.ttl;
    const commentChanged = comment !== undefined && comment !== existing.comment;
    const show = listCommand(target, context);
    if (!valuesChanged && !ttlChanged && !commentChanged) {
        return out(
            block({ record: label, id: existing.id, result: "already up to date (no-op)" }),
            helpBlock([`Run \`${show}\``]),
        );
    }
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                record: label,
                id: existing.id,
                ...(valuesChanged ? { values: `${list(existing.values)} -> ${list(values)}` } : {}),
                ...(ttlChanged ? { ttl: `${orDash(existing.ttl)} -> ${String(ttl)}` } : {}),
                ...(commentChanged ? { comment: `${orDash(existing.comment)} -> ${comment}` } : {}),
                effect: valuesChanged ? "replaces the record set's values" : "updates the record set",
            },
            rerunCommand(command, args, specs, [target.zone.id]),
        );
    }
    await runWrite({
        command: "dns record-set update",
        positionals: [existing.id],
        flags: { "--zone-id": target.zone.id, ...writeFlags(values, ttl, comment) },
        switches: ["--assume-yes", ...waitSwitches(seconds)],
        project,
        region: context.region,
        ...timeoutOption(seconds),
        failure: {
            service: "DNS",
            target: `DNS record set '${existing.id}'`,
            listCommand: show,
            timeoutHelp: waitTimeoutHelp(show),
            conflictHelp: [`Run \`${show}\``],
        },
    });
    return out(
        block({ record: label, id: existing.id, result: waitText("update", seconds) }),
        helpBlock([`Run \`${show}\``]),
    );
}

async function recordDelete(args: string[]): Promise<string> {
    const command = "stackit-axi dns record delete";
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG, ...WAIT_FLAGS, RECORD_FLAG];
    const parsed = parseArgs(args, specs, command);
    const [zoneRef = "", name = "", rawType = ""] = expectPositionals(
        parsed,
        3,
        3,
        `${command} <zone> <name> <TYPE> [--record <value>...] [--confirm]`,
    );
    passable("record name", name);
    const seconds = waitSeconds(parsed);
    const type = parseType(rawType);
    const values = recordValues(parsed, type);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const target = await resolveTarget(zoneRef, name, type, context, project);
    const label = `${target.fqdn} ${target.type}`;
    const show = listCommand(target, context);
    const existing = await findRecordSet(target, context, project);
    if (existing === undefined) return block({ record: label, result: "no such record set (no-op)" });
    const wanted = new Set(values.map((v) => normalize(type, v)));
    const removed =
        values.length === 0 ? existing.values : existing.values.filter((v) => wanted.has(normalize(type, v)));
    if (values.length > 0 && removed.length === 0) {
        return out(
            block({ record: label, id: existing.id, result: "none of these values are present (no-op)" }),
            helpBlock([`Run \`${show}\``]),
        );
    }
    const remaining = existing.values.filter((v) => !removed.includes(v));
    const whole = remaining.length === 0;
    // A partial delete sends the remaining values back as an update.
    if (remaining.some((v) => unsafeToResend(type, v))) throw longTxtError(label);
    for (const value of remaining) passable("--record", csvValue(value));
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                record: label,
                id: existing.id,
                remove: list(removed),
                effect: whole ? "deletes the whole record set" : `keeps ${remaining.length} other value(s)`,
            },
            rerunCommand(command, args, specs, [target.zone.id]),
        );
    }
    const failure = {
        service: "DNS",
        target: `DNS record set '${existing.id}'`,
        listCommand: show,
        timeoutHelp: waitTimeoutHelp(show),
        conflictHelp: [`Run \`${show}\``],
    };
    const common = { project, region: context.region, ...timeoutOption(seconds), failure };
    if (whole) {
        await runWrite({
            command: "dns record-set delete",
            positionals: [existing.id],
            flags: { "--zone-id": target.zone.id },
            switches: ["--assume-yes", ...waitSwitches(seconds)],
            ...common,
        });
    } else {
        await runWrite({
            command: "dns record-set update",
            positionals: [existing.id],
            flags: { "--zone-id": target.zone.id, ...writeFlags(remaining, undefined, undefined) },
            switches: ["--assume-yes", ...waitSwitches(seconds)],
            ...common,
        });
    }
    const result = waitedText(whole ? "record set deleted" : `removed ${removed.length} value(s)`, seconds);
    return out(block({ record: label, id: existing.id, result }), helpBlock([`Run \`${show}\``]));
}

/** Record set writes, keyed by the subcommand after `dns record`. */
export const DNS_RECORD_WRITES: Readonly<Record<string, WriteHandler>> = {
    create: recordCreate,
    update: recordUpdate,
    delete: recordDelete,
};

const DNS_SUBCOMMANDS = [
    "zone list",
    "zone show <zone-id|name|dns-name>",
    "record list <zone-id|name|dns-name>",
    ...Object.keys(DNS_RECORD_WRITES).map((write) => `record ${write} <zone> <name> <TYPE>`),
];

const DNS_EXAMPLES = [
    "stackit-axi dns zone list",
    "stackit-axi dns zone show example.com",
    "stackit-axi dns record list example.com",
    "stackit-axi dns record create example.com www A --record 192.0.2.10 --ttl 300",
    "stackit-axi dns record create example.com www A --record 192.0.2.10 --ttl 300 --confirm",
    "stackit-axi dns record update example.com www A --ttl 600 --confirm",
    "stackit-axi dns record delete example.com www A --record 192.0.2.10 --confirm",
];

export const DNS_HELP = `usage: stackit-axi dns <zone|record> <subcommand> [args] [flags]
subcommands[${DNS_SUBCOMMANDS.length}]:
  ${DNS_SUBCOMMANDS.join(", ")}
flags{zone list,record list}:
  ${LIST_FLAGS_HELP}
flags{zone show}:
  --full (complete object), --project <project-id>, --region <region>
flags{record create}:
  --record <value> (required, repeatable), --ttl <${MIN_TTL}-${MAX_TTL}>, --comment <text>, --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region
flags{record update}:
  --record <value> (repeatable, replaces all values), --ttl, --comment (at least one of the three), --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region
flags{record delete}:
  --record <value> (repeatable; removes only these values, else the whole record set), --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region
notes:
  A zone can be given by ID, name or DNS name (with or without the trailing dot, any case).
  --fields for zone list: ${ZONE_FIELDS.join(", ")}
  --fields for record list: ${RECORD_FIELDS.join(", ")}
  record create, update and delete preview what they would do until --confirm is given; names are relative (www), @ for the apex, or fully qualified.
  SOA and NS records at the zone apex are managed by StackIT DNS and refused.
  record sets owned by external-dns (ownership TXT at the same name or <type>-<name>) are never changed; custom --txt-prefix/--txt-suffix setups, encrypted ownership records (--txt-encrypt-enabled) and --txt-wildcard-replacement are not detected.
  TXT: the stackit CLI splits values over 255 bytes into strings; a quoted TXT value over 255 bytes is refused (give it unquoted), and so is one over 4049 bytes.
  No-op and delete by value compare AAAA canonically, and CNAME/ALIAS/DNAME/NS/PTR and MX/SRV targets without case and trailing dot.
examples[${DNS_EXAMPLES.length}]:
${DNS_EXAMPLES.map((example) => `  ${example}`).join("\n")}
`;

/** `dns record <write>` goes to its handler; everything else to the read-only `dnsCommand`. */
export async function dnsWriteCommand(args: string[]): Promise<string> {
    const [group, sub, ...rest] = args;
    const write =
        group === "record" && sub !== undefined && Object.hasOwn(DNS_RECORD_WRITES, sub)
            ? DNS_RECORD_WRITES[sub]
            : undefined;
    if (write) return write(rest);
    return dnsCommand(
        args,
        Object.keys(DNS_RECORD_WRITES).map((w) => `${w} <zone> <name> <TYPE>`),
    );
}
