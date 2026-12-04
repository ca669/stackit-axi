// Security group writes; the rule wording and flag set follow the stackit CLI (`security-group rule create`).
import { isIPv4, isIPv6 } from "node:net";
import {
    bool,
    expectPositionals,
    flag,
    flags,
    type FlagSpec,
    intFlag,
    parseArgs,
    type ParsedArgs,
    requireFlag,
} from "../args.js";
import { CONTEXT_FLAGS, contextFlags, requireProject, resolveContext, type ResolvedContext } from "../context.js";
import { axiError, usageError } from "../errors.js";
import { ipv6Bytes, ipv6Text } from "../ip.js";
import { arr, block, dig, helpBlock, type Json, num, obj, orDash, out, shellQuote, str } from "../render.js";
import { fetchList, findOne, formatLabels, idOf, resourceHelp, type WriteHandler } from "../resources.js";
import { isUuid } from "../validate.js";
import {
    assertUnmanaged,
    CONFIRM_FLAG,
    LABEL_FLAG,
    labelsArg,
    named,
    optionalPassable,
    parseLabels,
    pinned,
    preview,
    rerunCommand,
    runWrite,
    showCommand,
    showHint,
} from "../write.js";
import { SECURITY_GROUP, SECURITY_GROUP_FIELDS, SERVER } from "./iaas.js";

type Direction = "ingress" | "egress";
type Ethertype = "IPv4" | "IPv6";

/** A protocol by its normalised name, its number, or (stored rules) both. */
interface Protocol {
    name?: string;
    number?: number;
}

/** A rule in one normalised form, requested on the command line or stored (see `storedRule`). */
interface Rule {
    direction: string;
    ethertype: string;
    /** Absent means any protocol. */
    protocol?: Protocol;
    portMin?: number;
    portMax?: number;
    ipRange?: string;
    icmpType?: number;
    icmpCode?: number;
}

/** A rule as requested on the command line; the remote group is still a reference. */
interface RuleSpec extends Rule {
    direction: Direction;
    ethertype: Ethertype;
    remoteRef?: string;
    description?: string;
}

/** A rule as stored, with its remote group ID. */
interface StoredRule extends Rule {
    remoteId?: string;
}

const NAME_MAX = 127;
/** The protocol names the IaaS API accepts (`icmpv6` is taken as an alias of `ipv6-icmp`). */
const PROTOCOL_NAMES = [
    "ah",
    "dccp",
    "egp",
    "esp",
    "gre",
    "icmp",
    "igmp",
    "ipip",
    "ipv6-encap",
    "ipv6-frag",
    "ipv6-icmp",
    "ipv6-nonxt",
    "ipv6-opts",
    "ipv6-route",
    "ospf",
    "pgm",
    "rsvp",
    "sctp",
    "tcp",
    "udp",
    "udplite",
    "vrrp",
];
const PROTOCOL_ALIASES: Readonly<Record<string, string>> = { icmpv6: "ipv6-icmp" };
const PORT_PROTOCOLS = { names: ["tcp", "udp"], numbers: [6, 17] };
const ICMP_PROTOCOLS = { names: ["icmp", "ipv6-icmp"], numbers: [1, 58] };
/** Protocols that exist only in IPv6 (ipv6-encap also runs over IPv4, so it is not listed). */
const IPV6_ONLY_PROTOCOLS = {
    names: ["ipv6-icmp", "ipv6-route", "ipv6-frag", "ipv6-nonxt", "ipv6-opts"],
    numbers: [58, 43, 44, 59, 60],
};
const IPV4_ONLY_PROTOCOLS = { names: ["icmp"], numbers: [1] };

const RULE_FLAGS: readonly FlagSpec[] = [
    { name: "--direction" },
    { name: "--protocol" },
    { name: "--port" },
    { name: "--ip-range" },
    { name: "--remote-group" },
    { name: "--ethertype" },
    { name: "--icmp-type" },
    { name: "--icmp-code" },
];
const DESCRIPTION_FLAG: FlagSpec = { name: "--description" };

function listCommand(context: ResolvedContext): string {
    return `stackit-axi security-group list${context.carry}`;
}

// ---------------------------------------------------------------------------
// create

const CREATE_SPECS: readonly FlagSpec[] = [
    ...CONTEXT_FLAGS,
    CONFIRM_FLAG,
    { name: "--name" },
    DESCRIPTION_FLAG,
    { name: "--stateless", boolean: true },
    LABEL_FLAG,
];

async function securityGroupCreate(args: string[]): Promise<string> {
    const command = "stackit-axi security-group create";
    const usage = `${command} --name <name> [--description <text>] [--stateless] [--label k=v] --confirm`;
    const parsed = parseArgs(args, CREATE_SPECS, command);
    expectPositionals(parsed, 0, 0, usage);
    const name = requireFlag(parsed, "--name", usage);
    if (name.length > NAME_MAX || name.startsWith("-")) {
        throw usageError(`invalid --name '${name}' - 1-${NAME_MAX} characters, not starting with '-'`);
    }
    const description = optionalPassable(parsed, "--description");
    const stateless = bool(parsed, "--stateless");
    const labels = parseLabels(flags(parsed, "--label"));
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const groups = await fetchList(SECURITY_GROUP, context, project);
    const existing = groups.find((g) => str(g["name"]) === name);
    if (existing !== undefined) {
        return out(
            block({ security_group: name, id: idOf(existing), result: "already exists (no-op)" }),
            helpBlock([showHint("security-group", idOf(existing), context)]),
        );
    }
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                name,
                stateful: stateless
                    ? "no - every direction needs its own rule"
                    : "yes - return traffic is allowed automatically",
                ...(description === undefined ? {} : { description }),
                ...(Object.keys(labels).length === 0 ? {} : { labels: formatLabels(labels) }),
                effect: "creates the security group; add rules with `security-group rule add`",
            },
            rerunCommand(command, args, CREATE_SPECS),
        );
    }
    const labelValue = labelsArg(labels);
    const created = await runWrite({
        command: "security-group create",
        flags: {
            "--name": name,
            ...(description === undefined ? {} : { "--description": description }),
            ...(labelValue === undefined ? {} : { "--labels": labelValue }),
        },
        switches: ["--assume-yes", ...(stateless ? ["--stateful=false"] : [])],
        project,
        region: context.region,
        failure: {
            service: SECURITY_GROUP.service,
            listCommand: listCommand(context),
            timeoutHelp: [
                "Do not retry blindly: StackIT may have created the security group",
                `Run \`${listCommand(context)}\` and check before creating another`,
            ],
            conflictHelp: [`Run \`${listCommand(context)}\` to see the existing groups`],
        },
    });
    const id = str(obj(created)["id"]);
    return out(
        block({ security_group: name, id: orDash(id), result: "created" }),
        helpBlock([id === "" ? `Run \`${listCommand(context)}\`` : showHint("security-group", id, context)]),
    );
}

// ---------------------------------------------------------------------------
// delete

const DELETE_SPECS: readonly FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG];

async function securityGroupDelete(args: string[]): Promise<string> {
    const command = "stackit-axi security-group delete";
    const parsed = parseArgs(args, DELETE_SPECS, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, `${command} <id|name> --confirm`);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const group = await findOne(SECURITY_GROUP, ref, context, project);
    assertUnmanaged("security group", group);
    const name = str(group["name"]);
    const id = idOf(group);
    if (!bool(parsed, "--confirm")) {
        const servers = await fetchList(SERVER, context, project);
        const users = servers
            .filter((server) =>
                arr(server["nics"]).some((nic) => arr(obj(nic)["securityGroups"]).some((groupId) => groupId === id)),
            )
            .map((server) => str(server["name"]));
        return preview(
            context,
            project,
            command,
            {
                security_group: name,
                id,
                rules: arr(group["rules"]).length,
                used_by: users.length === 0 ? "no server" : users.join(", "),
                effect: "deletes the group and its rules; StackIT refuses it while a server or another group's rule uses it",
            },
            rerunCommand(command, args, DELETE_SPECS, [id]),
        );
    }
    await runWrite({
        command: "security-group delete",
        positionals: [id],
        switches: ["--assume-yes"],
        project,
        region: context.region,
        failure: {
            service: SECURITY_GROUP.service,
            target: `security group '${id}'`,
            listCommand: listCommand(context),
            conflictHelp: [`${showHint("security-group", id, context)} to see what still uses the group`],
        },
    });
    return out(block({ security_group: name, id, result: "deleted" }), helpBlock([`Run \`${listCommand(context)}\``]));
}

// ---------------------------------------------------------------------------
// rule flags

function parseDirection(raw: string | undefined, usage: string): Direction {
    if (raw === undefined) throw usageError("--direction is required (ingress or egress)", [`usage: ${usage}`]);
    if (raw !== "ingress" && raw !== "egress") {
        throw usageError(`invalid --direction '${raw}' - expected ingress or egress`);
    }
    return raw;
}

/** A protocol name lower-cased, with `icmpv6` as `ipv6-icmp`. */
function protocolName(raw: string): string {
    const name = raw.toLowerCase();
    return PROTOCOL_ALIASES[name] ?? name;
}

function parseProtocol(raw: string): Protocol {
    if (/^\d+$/.test(raw)) {
        const number = Number(raw);
        if (number > 255) throw usageError(`invalid --protocol '${raw}' - a protocol number is 0-255`);
        return { number };
    }
    const name = protocolName(raw);
    if (!PROTOCOL_NAMES.includes(name)) {
        throw usageError(`invalid --protocol '${raw}'`, [
            `use a number 0-255 or one of: ${PROTOCOL_NAMES.join(", ")} (icmpv6 is taken as ipv6-icmp)`,
        ]);
    }
    return { name };
}

/** Is the protocol one of these, by name or by number? */
function protocolIn(protocol: Protocol | undefined, names: readonly string[], numbers: readonly number[]): boolean {
    if (protocol === undefined) return false;
    if (protocol.name !== undefined && names.includes(protocol.name)) return true;
    return protocol.number !== undefined && numbers.includes(protocol.number);
}

function parsePort(raw: string): { min: number; max: number } {
    const match = /^(\d+)(?:-(\d+))?$/.exec(raw);
    const min = Number(match?.[1]);
    const max = Number(match?.[2] ?? match?.[1]);
    if (match === null || min < 1 || max > 65535 || min > max) {
        throw usageError(`invalid --port '${raw}' - expected a port 1-65535 or min-max`);
    }
    return { min, max };
}

/** The API omits the port range when it covers every port, so 1-65535 is the same as no range. */
function isFullPortRange(port: { min: number; max: number }): boolean {
    return port.min === 1 && port.max === 65535;
}

/** A CIDR with the prefix length made explicit (a bare address is /32 or /128) and its family. */
function parseIpRange(raw: string): { cidr: string; ethertype: Ethertype } {
    const [address = "", prefix, ...rest] = raw.split("/");
    const v4 = isIPv4(address);
    const v6 = !v4 && isIPv6(address);
    const max = v4 ? 32 : 128;
    if (
        rest.length > 0 ||
        (!v4 && !v6) ||
        (prefix !== undefined && (!/^\d{1,3}$/.test(prefix) || Number(prefix) > max))
    ) {
        throw usageError(`invalid --ip-range '${raw}' - expected an IPv4 or IPv6 CIDR such as 10.0.0.0/8`);
    }
    return { cidr: `${address.toLowerCase()}/${prefix ?? max}`, ethertype: v4 ? "IPv4" : "IPv6" };
}

/**
 * A CIDR in one form for comparing: host bits cleared, IPv6 in its canonical text, a bare
 * address with its full prefix. Anything that does not parse compares lower-cased as given.
 */
function normalizeCidr(cidr: string): string {
    const [address = "", prefixText, ...rest] = cidr.split("/");
    const v4 = isIPv4(address);
    if (rest.length > 0 || (!v4 && !isIPv6(address))) return cidr.toLowerCase();
    const prefix = prefixText === undefined ? (v4 ? 32 : 128) : Number(prefixText);
    const bytes = v4 ? address.split(".").map(Number) : ipv6Bytes(address);
    const masked = bytes.map((byte, i) => {
        const bits = Math.min(Math.max(prefix - 8 * i, 0), 8);
        return byte & ((0xff << (8 - bits)) & 0xff);
    });
    return `${v4 ? masked.join(".") : ipv6Text(masked)}/${prefix}`;
}

function optionalByte(parsed: ParsedArgs, name: string): number | undefined {
    return flag(parsed, name) === undefined ? undefined : intFlag(parsed, name, 0, { min: 0, max: 255 });
}

/**
 * The rule flags as one validated rule; every usage error is raised before any StackIT call.
 * The protocol/family checks and the description apply to `add` only: a rule made in the portal
 * must stay removable by flags.
 */
function parseRule(parsed: ParsedArgs, usage: string, mode: "add" | "remove"): RuleSpec {
    const adding = mode === "add";
    const direction = parseDirection(flag(parsed, "--direction"), usage);
    const rawProtocol = flag(parsed, "--protocol");
    const protocol = rawProtocol === undefined ? undefined : parseProtocol(rawProtocol);
    const rawPort = flag(parsed, "--port");
    if (rawPort !== undefined && !protocolIn(protocol, PORT_PROTOCOLS.names, PORT_PROTOCOLS.numbers)) {
        throw usageError(
            rawProtocol === undefined
                ? "--port requires --protocol tcp or udp"
                : `--port only works with --protocol tcp or udp, not '${rawProtocol}'`,
        );
    }
    const parsedPort = rawPort === undefined ? undefined : parsePort(rawPort);
    const port = parsedPort !== undefined && isFullPortRange(parsedPort) ? undefined : parsedPort;
    const icmpType = optionalByte(parsed, "--icmp-type");
    const icmpCode = optionalByte(parsed, "--icmp-code");
    if (icmpType !== undefined || icmpCode !== undefined) {
        if (!protocolIn(protocol, ICMP_PROTOCOLS.names, ICMP_PROTOCOLS.numbers)) {
            throw usageError("--icmp-type and --icmp-code only work with --protocol icmp or ipv6-icmp");
        }
        if (icmpType === undefined || icmpCode === undefined) {
            throw usageError("--icmp-type and --icmp-code must be given together");
        }
    }
    const rawRange = flag(parsed, "--ip-range");
    const remoteRef = flag(parsed, "--remote-group");
    if (rawRange !== undefined && remoteRef !== undefined) {
        throw usageError("--ip-range and --remote-group cannot be combined");
    }
    const range = rawRange === undefined ? undefined : parseIpRange(rawRange);
    const rawEthertype = flag(parsed, "--ethertype");
    const ipv6Only = protocolIn(protocol, IPV6_ONLY_PROTOCOLS.names, IPV6_ONLY_PROTOCOLS.numbers);
    const ipv4Only = protocolIn(protocol, IPV4_ONLY_PROTOCOLS.names, IPV4_ONLY_PROTOCOLS.numbers);
    let ethertype: Ethertype = range?.ethertype ?? (ipv6Only ? "IPv6" : "IPv4");
    if (rawEthertype !== undefined) {
        const given =
            rawEthertype.toLowerCase() === "ipv4" ? "IPv4" : rawEthertype.toLowerCase() === "ipv6" ? "IPv6" : undefined;
        if (given === undefined) throw usageError(`invalid --ethertype '${rawEthertype}' - expected IPv4 or IPv6`);
        if (range !== undefined && range.ethertype !== given) {
            throw usageError(
                `--ethertype ${given} does not match the ${range.ethertype} --ip-range '${rawRange ?? ""}'`,
            );
        }
        ethertype = given;
    }
    if (adding && ipv6Only && ethertype === "IPv4") {
        throw usageError(
            `--protocol ${rawProtocol ?? ""} is IPv6 only and cannot be used with IPv4 (--ethertype or --ip-range)`,
        );
    }
    if (adding && ipv4Only && ethertype === "IPv6") {
        throw usageError(
            `--protocol ${rawProtocol ?? ""} is IPv4 only and cannot be used with IPv6 (--ethertype or --ip-range)`,
            ["Use `--protocol ipv6-icmp` for IPv6"],
        );
    }
    const description = adding ? optionalPassable(parsed, "--description") : undefined;
    return {
        direction,
        ethertype,
        ...(protocol === undefined ? {} : { protocol }),
        ...(port === undefined ? {} : { portMin: port.min, portMax: port.max }),
        ...(range === undefined ? {} : { ipRange: range.cidr }),
        ...(remoteRef === undefined ? {} : { remoteRef }),
        ...(icmpType === undefined ? {} : { icmpType }),
        ...(icmpCode === undefined ? {} : { icmpCode }),
        ...(description === undefined ? {} : { description }),
    };
}

function hasRuleFlags(parsed: ParsedArgs): boolean {
    return RULE_FLAGS.some((spec) => parsed.values.has(spec.name));
}

// ---------------------------------------------------------------------------
// matching and wording

/** A stored rule in the same normalised form as a requested one. */
function storedRule(rule: Json): StoredRule {
    const name = str(dig(rule, "protocol", "name"));
    const number = num(dig(rule, "protocol", "number"));
    const protocol: Protocol = {
        ...(name === "" ? {} : { name: protocolName(name) }),
        ...(number === undefined ? {} : { number }),
    };
    const portMin = num(dig(rule, "portRange", "min"));
    const portMax = num(dig(rule, "portRange", "max"));
    const ipRange = str(rule["ipRange"]);
    const remoteId = str(rule["remoteSecurityGroupId"]);
    const icmpType = num(dig(rule, "icmpParameters", "type"));
    const icmpCode = num(dig(rule, "icmpParameters", "code"));
    return {
        direction: str(rule["direction"]),
        ethertype: str(rule["ethertype"]) || "IPv4",
        ...(name === "" && number === undefined ? {} : { protocol }),
        ...(portMin === undefined ? {} : { portMin }),
        ...(portMax === undefined ? {} : { portMax }),
        ...(ipRange === "" ? {} : { ipRange }),
        ...(remoteId === "" ? {} : { remoteId }),
        ...(icmpType === undefined ? {} : { icmpType }),
        ...(icmpCode === undefined ? {} : { icmpCode }),
    };
}

/** A requested protocol matches a stored one by its name, or by its number. */
function sameProtocol(stored: Protocol | undefined, want: Protocol | undefined): boolean {
    if (want === undefined) return stored === undefined;
    if (want.name !== undefined) return stored?.name === want.name;
    return stored?.number === want.number;
}

function sameCidr(a: string | undefined, b: string | undefined): boolean {
    return (a === undefined ? "" : normalizeCidr(a)) === (b === undefined ? "" : normalizeCidr(b));
}

/** Does the stored rule equal the requested one? The description is ignored. */
function ruleMatches(stored: StoredRule, want: RuleSpec, remoteId: string | undefined): boolean {
    return (
        stored.direction === want.direction &&
        stored.ethertype === want.ethertype &&
        sameProtocol(stored.protocol, want.protocol) &&
        stored.portMin === want.portMin &&
        stored.portMax === want.portMax &&
        sameCidr(stored.ipRange, want.ipRange) &&
        stored.remoteId === remoteId &&
        stored.icmpType === want.icmpType &&
        stored.icmpCode === want.icmpCode
    );
}

/** `ingress IPv4 tcp 443 from 10.0.0.0/8`; the remote is the IP range, else the named remote group. */
function ruleText(rule: Rule, remoteGroup: string | undefined): string {
    const protocol =
        rule.protocol?.name ?? (rule.protocol?.number === undefined ? "any" : String(rule.protocol.number));
    const { portMin: min, portMax: max } = rule;
    const port =
        min === undefined && max === undefined
            ? []
            : [min === max || max === undefined || min === undefined ? String(min ?? max) : `${min}-${max}`];
    const remote = rule.ipRange ?? (remoteGroup === undefined ? "anywhere" : `group ${remoteGroup}`);
    return [
        rule.direction,
        rule.ethertype,
        protocol,
        ...port,
        rule.direction === "ingress" ? "from" : "to",
        remote,
    ].join(" ");
}

/** The remote group of a rule request, resolved by ID or name. */
async function resolveRemote(
    rule: RuleSpec,
    context: ResolvedContext,
    project: string,
    refuseManaged: boolean,
): Promise<Json | undefined> {
    if (rule.remoteRef === undefined) return undefined;
    const remote = await findOne(SECURITY_GROUP, rule.remoteRef, context, project);
    if (refuseManaged) assertUnmanaged("security group", remote);
    return remote;
}

// ---------------------------------------------------------------------------
// rule add

const ADD_SPECS: readonly FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG, ...RULE_FLAGS, DESCRIPTION_FLAG];

async function ruleAdd(args: string[]): Promise<string> {
    const command = "stackit-axi security-group rule add";
    const usage = `${command} <group> --direction <ingress|egress> [--protocol <p>] [--port <n|min-max>] [--ip-range <cidr>] --confirm`;
    const parsed = parseArgs(args, ADD_SPECS, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, usage);
    const rule = parseRule(parsed, usage, "add");
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const group = await findOne(SECURITY_GROUP, ref, context, project);
    assertUnmanaged("security group", group);
    const remote = await resolveRemote(rule, context, project, true);
    const groupName = str(group["name"]);
    const groupId = idOf(group);
    const remoteId = remote === undefined ? undefined : idOf(remote);
    const text = ruleText(rule, remote === undefined ? undefined : str(remote["name"]));
    const existing = arr(group["rules"])
        .map(obj)
        .find((candidate) => ruleMatches(storedRule(candidate), rule, remoteId));
    if (existing !== undefined) {
        return out(
            block({
                security_group: groupName,
                rule: text,
                rule_id: orDash(existing["id"]),
                result: "already present (no-op)",
            }),
            helpBlock([showHint("security-group", groupId, context)]),
        );
    }
    if (!bool(parsed, "--confirm")) {
        const open = rule.direction === "ingress" && rule.ipRange === undefined && rule.remoteRef === undefined;
        return preview(
            context,
            project,
            command,
            {
                security_group: named(groupName, groupId),
                rule: text,
                effect:
                    rule.direction === "ingress"
                        ? "allows matching inbound traffic to every server in the group"
                        : "allows matching outbound traffic from every server in the group",
            },
            rerunCommand(command, args, ADD_SPECS, [groupId]),
            open ? ["Ingress from anywhere opens the port to the internet"] : [],
        );
    }
    const protocolFlag =
        rule.protocol?.name !== undefined
            ? { "--protocol-name": rule.protocol.name }
            : rule.protocol?.number !== undefined
              ? { "--protocol-number": String(rule.protocol.number) }
              : {};
    const created = await runWrite({
        command: "security-group rule create",
        flags: {
            "--security-group-id": groupId,
            "--direction": rule.direction,
            ...protocolFlag,
            ...(rule.portMin === undefined ? {} : { "--port-range-min": String(rule.portMin) }),
            ...(rule.portMax === undefined ? {} : { "--port-range-max": String(rule.portMax) }),
            ...(rule.ipRange === undefined ? {} : { "--ip-range": rule.ipRange }),
            ...(remoteId === undefined ? {} : { "--remote-security-group-id": remoteId }),
            "--ether-type": rule.ethertype,
            ...(rule.icmpType === undefined ? {} : { "--icmp-parameter-type": String(rule.icmpType) }),
            ...(rule.icmpCode === undefined ? {} : { "--icmp-parameter-code": String(rule.icmpCode) }),
            ...(rule.description === undefined ? {} : { "--description": rule.description }),
        },
        switches: ["--assume-yes"],
        project,
        region: context.region,
        failure: {
            service: SECURITY_GROUP.service,
            target: `security group '${groupId}'`,
            listCommand: listCommand(context),
            timeoutHelp: [
                "Do not retry blindly: StackIT may have added the rule",
                `${showHint("security-group", groupId, context)} and check before adding it again`,
            ],
            conflictHelp: [`${showHint("security-group", groupId, context)} to see the current rules`],
        },
    });
    return out(
        block({ security_group: groupName, rule: text, rule_id: orDash(obj(created)["id"]), result: "added" }),
        helpBlock([showHint("security-group", groupId, context)]),
    );
}

// ---------------------------------------------------------------------------
// rule remove

const REMOVE_SPECS: readonly FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG, ...RULE_FLAGS];

/** The rule to remove and its text; `target` is absent when no rule matches (by flags only). */
interface RuleChoice {
    target: Json | undefined;
    text: string;
}

async function ruleById(
    group: Json,
    ruleId: string,
    context: ResolvedContext,
    project: string,
): Promise<{ target: Json; text: string }> {
    const target = arr(group["rules"])
        .map(obj)
        .find((candidate) => idOf(candidate).toLowerCase() === ruleId.toLowerCase());
    if (target === undefined) {
        throw axiError(`rule ${ruleId} not found in security group ${str(group["name"])}`, "NOT_FOUND", [
            `${showHint("security-group", idOf(group), context)} to see the rules`,
        ]);
    }
    const stored = storedRule(target);
    let remoteGroup: string | undefined;
    if (stored.remoteId !== undefined) {
        const remote = (await fetchList(SECURITY_GROUP, context, project)).find((g) => idOf(g) === stored.remoteId);
        remoteGroup = remote === undefined ? stored.remoteId : str(remote["name"]) || stored.remoteId;
    }
    return { target, text: ruleText(stored, remoteGroup) };
}

async function ruleByFlags(
    group: Json,
    wanted: RuleSpec,
    context: ResolvedContext,
    project: string,
): Promise<RuleChoice> {
    const remote = await resolveRemote(wanted, context, project, false);
    const remoteId = remote === undefined ? undefined : idOf(remote);
    const text = ruleText(wanted, remote === undefined ? undefined : str(remote["name"]));
    const matches = arr(group["rules"])
        .map(obj)
        .filter((candidate) => ruleMatches(storedRule(candidate), wanted, remoteId));
    if (matches.length > 1) {
        const groupId = idOf(group);
        throw usageError(`${matches.length} rules match: ${text} - remove one by its rule ID`, [
            ...matches.map(
                (m) =>
                    `Run \`stackit-axi security-group rule remove ${shellQuote(groupId)} ${shellQuote(idOf(m))}${context.carry}${pinned(context, project)} --confirm\``,
            ),
        ]);
    }
    return { target: matches[0], text };
}

async function ruleRemove(args: string[]): Promise<string> {
    const command = "stackit-axi security-group rule remove";
    const usage = `${command} <group> (<rule-id> | --direction <ingress|egress> [rule flags]) --confirm`;
    const parsed = parseArgs(args, REMOVE_SPECS, command);
    const [ref = "", ruleId] = expectPositionals(parsed, 1, 2, usage);
    // Resolved first so the usage hints below carry --project/--region.
    const context = await resolveContext(contextFlags(parsed));
    const rulesHint = `${showHint("security-group", ref, context)} to see the rule IDs`;
    const byFlags = hasRuleFlags(parsed);
    if (ruleId !== undefined && byFlags) {
        throw usageError("give either a rule ID or rule flags, not both", [`usage: ${usage}`]);
    }
    if (ruleId === undefined && !byFlags) {
        throw usageError("missing rule: give a rule ID or the rule flags", [`usage: ${usage}`, rulesHint]);
    }
    if (ruleId !== undefined && !isUuid(ruleId)) {
        throw usageError(`invalid rule ID '${ruleId}' - expected a UUID`, [rulesHint]);
    }
    const selector: { id: string } | { wanted: RuleSpec } =
        ruleId === undefined ? { wanted: parseRule(parsed, usage, "remove") } : { id: ruleId };
    const project = requireProject(context);
    const group = await findOne(SECURITY_GROUP, ref, context, project);
    assertUnmanaged("security group", group);
    const groupName = str(group["name"]);
    const groupId = idOf(group);
    const { target, text }: RuleChoice =
        "id" in selector
            ? await ruleById(group, selector.id, context, project)
            : await ruleByFlags(group, selector.wanted, context, project);
    if (target === undefined) {
        return out(
            block({ security_group: groupName, rule: text, result: "no such rule (no-op)" }),
            helpBlock([
                `Rules match on --ethertype too (default IPv4; IPv6 with an IPv6 --ip-range or an IPv6-only protocol); run \`${showCommand("security-group", groupId, context)}\``,
            ]),
        );
    }
    const targetId = idOf(target);
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                security_group: named(groupName, groupId),
                rule: text,
                rule_id: targetId,
                effect: "traffic this rule allowed is no longer allowed",
            },
            rerunCommand(command, args, REMOVE_SPECS, [groupId]),
        );
    }
    await runWrite({
        command: "security-group rule delete",
        positionals: [targetId],
        flags: { "--security-group-id": groupId },
        switches: ["--assume-yes"],
        project,
        region: context.region,
        failure: {
            service: SECURITY_GROUP.service,
            target: `rule '${targetId}'`,
            listCommand: listCommand(context),
            conflictHelp: [`${showHint("security-group", groupId, context)} to see the current rules`],
        },
    });
    return out(
        block({ security_group: groupName, rule: text, rule_id: targetId, result: "removed" }),
        helpBlock([showHint("security-group", groupId, context)]),
    );
}

async function securityGroupRule(args: string[]): Promise<string> {
    const [sub, ...rest] = args;
    if (sub === "add") return ruleAdd(rest);
    if (sub === "remove") return ruleRemove(rest);
    throw usageError(
        sub === undefined
            ? "missing security-group rule subcommand"
            : `unknown security-group rule subcommand '${sub}'`,
        ["subcommands: add <group>, remove <group> [<rule-id>]", "Run `stackit-axi security-group --help`"],
    );
}

export const SECURITY_GROUP_WRITES: Readonly<Record<string, WriteHandler>> = {
    create: securityGroupCreate,
    delete: securityGroupDelete,
    rule: securityGroupRule,
};

export const SECURITY_GROUP_HELP = resourceHelp(
    "security-group",
    "<id|name>",
    "show includes the rules: id, direction, ethertype, protocol, port_range (min-max or any), remote (IP range, remote group or any).",
    SECURITY_GROUP_FIELDS,
    ["stackit-axi security-group list", "stackit-axi security-group show default"],
    {
        subcommands: ["create", "delete <id|name>", "rule add <group>", "rule remove <group> [<rule-id>]"],
        flags: [
            [
                "create",
                "--name <name> (required, 1-127 chars), --description <text>, --stateless (default: stateful), --label k=v (repeatable), --confirm (preview without it), --project, --region",
            ],
            ["delete", "--confirm (preview without it), --project, --region"],
            [
                "rule add,rule remove",
                "--direction <ingress|egress> (required when adding or removing by flags), --protocol <name|0-255> (tcp, udp, icmp, ipv6-icmp (alias icmpv6), ah, dccp, egp, esp, gre, igmp, ipip, ipv6-encap, ipv6-frag, ipv6-nonxt, ipv6-opts, ipv6-route, ospf, pgm, rsvp, sctp, udplite, vrrp), --port <n|min-max> (tcp/udp only, needs --protocol), --ip-range <cidr> (a bare IP becomes /32 or /128), --remote-group <id|name> (not with --ip-range), --ethertype <IPv4|IPv6> (default IPv4; IPv6 with an IPv6 --ip-range or an IPv6-only protocol such as ipv6-icmp), --icmp-type <0-255> --icmp-code <0-255> (together; icmp/ipv6-icmp only), --confirm (preview without it), --project, --region",
            ],
            ["rule add", "--description <text>"],
            ["rule remove", "<rule-id> instead of the rule flags (the ID `security-group show` prints)"],
        ],
        notes: [
            "Every change that can open or cut traffic previews until --confirm. Rule add is a no-op when an equal rule exists; remove by rule ID (shown by `security-group show`) or by the same flags.",
            "Groups managed by SKE or a load balancer (names like loadbalancer/...) are refused.",
        ],
        examples: [
            "stackit-axi security-group create --name web --confirm",
            "stackit-axi security-group rule add web --direction ingress --protocol tcp --port 443 --confirm",
            "stackit-axi security-group rule add web --direction ingress --protocol tcp --port 22 --ip-range 10.0.0.0/8",
            "stackit-axi security-group rule remove web <rule-id> --confirm",
            "stackit-axi security-group rule remove web --direction ingress --protocol tcp --port 443 --confirm",
            "stackit-axi security-group delete web",
        ],
    },
);
