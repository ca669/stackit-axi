import { expectPositionals, parseArgs } from "../args.js";
import { contextFlags, requireProject, resolveContext } from "../context.js";
import { usageError } from "../errors.js";
import { type Json, num, obj, orDash, shellQuote, str } from "../render.js";
import {
    assertRef,
    fetchList,
    formatLabels,
    fullObject,
    idOf,
    joined,
    LIST_FLAGS,
    listItems,
    listOptions,
    listResource,
    matchOne,
    renderList,
    type ResourceDef,
    showResource,
    sortItems,
} from "../resources.js";
import { runStackit } from "../stackit.js";
import { isUuid } from "../validate.js";

/** DNS names compare without the trailing dot and case-insensitively. */
export const dnsKey = (name: string): string => name.replace(/\.$/, "").toLowerCase();

export const ZONE_FIELDS = [
    "acl",
    "active",
    "contactEmail",
    "creationFinished",
    "creationStarted",
    "defaultTTL",
    "description",
    "dnsName",
    "error",
    "expireTime",
    "id",
    "isReverseZone",
    "labels",
    "name",
    "negativeCache",
    "primaries",
    "primaryNameServer",
    "recordCount",
    "refreshTime",
    "retryTime",
    "serialNumber",
    "state",
    "type",
    "updateFinished",
    "updateStarted",
    "visibility",
];
export const RECORD_FIELDS = [
    "active",
    "comment",
    "creationFinished",
    "creationStarted",
    "error",
    "id",
    "name",
    "records",
    "state",
    "ttl",
    "type",
    "updateFinished",
    "updateStarted",
];

export const DNS_ZONE: ResourceDef = {
    cmd: "dns zone",
    noun: "DNS zone",
    plural: "zones",
    listCommand: "dns zone list",
    describeCommand: "dns zone describe",
    service: "DNS",
    ref: "id-or-name",
    refLabel: "<zone-id|name|dns-name>",
    fields: ZONE_FIELDS,
    wrappers: ["zone"],
    row: (z) => ({
        id: idOf(z),
        dns_name: str(z["dnsName"]),
        state: orDash(z["state"]),
        records: num(z["recordCount"]) ?? null,
    }),
    sortKey: (z) => str(z["dnsName"]) || str(z["name"]),
    matches: (z, ref) => dnsKey(str(z["name"])) === dnsKey(ref) || dnsKey(str(z["dnsName"])) === dnsKey(ref),
    detail: (z) => ({
        id: idOf(z),
        name: str(z["name"]),
        dns_name: str(z["dnsName"]),
        state: orDash(z["state"]),
        active: z["active"] === true,
        type: orDash(z["type"]),
        visibility: orDash(z["visibility"]),
        records: num(z["recordCount"]) ?? null,
        default_ttl: num(z["defaultTTL"]) ?? null,
        primary_name_server: orDash(z["primaryNameServer"]),
        serial_number: num(z["serialNumber"]) ?? null,
        contact_email: orDash(z["contactEmail"]),
        acl: orDash(z["acl"]),
        reverse_zone: z["isReverseZone"] === true,
        description: orDash(z["description"]),
        labels: formatLabels(z["labels"]),
        created_at: orDash(z["creationFinished"]),
    }),
    showHelp: (z, c) => [`Run \`stackit-axi dns record list ${shellQuote(idOf(z))}${c.carry}\` for the record sets`],
};

function recordRow(r: Json): Json {
    return {
        name: str(r["name"]),
        type: orDash(r["type"]),
        ttl: num(r["ttl"]) ?? null,
        records: joined(r["records"], (record) => str(obj(record)["content"])),
    };
}

async function recordList(args: readonly string[]): Promise<string> {
    const command = "stackit-axi dns record list";
    const usage = `${command} <zone-id|name|dns-name>`;
    const parsed = parseArgs(args, LIST_FLAGS, command);
    const [zoneRef = ""] = expectPositionals(parsed, 1, 1, usage);
    assertRef("DNS zone", zoneRef);
    const options = listOptions(parsed, RECORD_FIELDS, command);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    let zoneId = zoneRef;
    let zoneLabel = zoneRef;
    if (!isUuid(zoneRef)) {
        const zone = matchOne(DNS_ZONE, await fetchList(DNS_ZONE, context, project), zoneRef, context);
        zoneId = idOf(zone);
        zoneLabel = str(zone["dnsName"]) || zoneRef;
    }
    const value = await runStackit({
        command: "dns record-set list",
        flags: { "--zone-id": zoneId },
        project,
        region: context.region,
        failure: {
            service: "DNS",
            target: `DNS zone '${zoneRef}'`,
            listCommand: `stackit-axi dns zone list${context.carry}`,
        },
    });
    const items = sortItems(listItems(value), (r) => `${str(r["name"])} ${str(r["type"])}`);
    const zoneShow = `Run \`stackit-axi dns zone show ${shellQuote(zoneRef)}${context.carry}\` for the zone`;
    return renderList({
        cmd: "dns record",
        plural: "records",
        items,
        options,
        row: recordRow,
        fullRow: fullObject,
        emptyText: `0 record sets in zone ${zoneLabel}`,
        emptyHelp: [zoneShow],
        help: [zoneShow],
        moreArgs: ` ${shellQuote(zoneRef)}`,
        carry: context.carry,
    });
}

/** `recordWrites` names the record write subcommands for the hint of an unknown subcommand. */
export async function dnsCommand(args: string[], recordWrites: readonly string[] = []): Promise<string> {
    const [group, sub, ...rest] = args;
    if (group === "zone" && sub === "list") return listResource(DNS_ZONE, rest);
    if (group === "zone" && sub === "show") return showResource(DNS_ZONE, rest);
    if (group === "record" && sub === "list") return recordList(rest);
    const what =
        group === undefined
            ? "missing dns subcommand"
            : `unknown dns subcommand '${[group, sub].filter(Boolean).join(" ")}'`;
    throw usageError(what, [
        `subcommands: ${["zone list", "zone show <zone>", "record list <zone>", ...recordWrites.map((w) => `record ${w}`)].join(", ")}`,
        "Run `stackit-axi dns --help`",
    ]);
}
