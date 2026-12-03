import { arr, dig, type Json, num, obj, orDash, shellQuote, str, tally } from "../render.js";
import { formatLabels, idOf, joined, resourceHelp, type ResourceDef, type Summary } from "../resources.js";

/** Top-level keys of the SDK models (stackit CLI 0.51.0 and 0.78.1) that `--fields` may add; `userData` is never one. */
export const SERVER_FIELDS = [
    "affinityGroup",
    "availabilityZone",
    "bootVolume",
    "createdAt",
    "errorMessage",
    "id",
    "imageId",
    "keypairName",
    "labels",
    "launchedAt",
    "machineType",
    "maintenanceWindow",
    "metadata",
    "name",
    "nics",
    "powerStatus",
    "securityGroups",
    "serviceAccountMails",
    "status",
    "updatedAt",
    "volumes",
];
export const VOLUME_FIELDS = [
    "availabilityZone",
    "bootable",
    "createdAt",
    "description",
    "encrypted",
    "id",
    "labels",
    "name",
    "performanceClass",
    "serverId",
    "size",
    "source",
    "status",
    "updatedAt",
];
const NETWORK_FIELDS = [
    "createdAt",
    "dhcp",
    "id",
    "ipv4",
    "ipv6",
    "labels",
    "name",
    "routed",
    "routingTableId",
    "status",
    "updatedAt",
];
export const PUBLIC_IP_FIELDS = ["id", "ip", "labels", "networkInterface"];
export const SECURITY_GROUP_FIELDS = [
    "createdAt",
    "description",
    "id",
    "labels",
    "name",
    "rules",
    "stateful",
    "updatedAt",
];

/** IPv4 addresses sort numerically by octet; anything else (IPv6) sorts as a string. */
function ipSortKey(ip: string): string {
    const octets = ip.split(".");
    if (octets.length !== 4 || !octets.every((o) => /^\d{1,3}$/.test(o))) return ip;
    return octets.map((o) => o.padStart(3, "0")).join(".");
}

/** cloud-init user data may contain secrets: never print it, only that it exists. */
function userDataMarker(value: unknown): string | undefined {
    const data = str(value);
    return data === "" ? undefined : `present (${data.length} chars, not shown)`;
}

function serverFull(item: Json): Json {
    const copy: Json = { ...item };
    const marker = userDataMarker(item["userData"]);
    if (marker === undefined) delete copy["userData"];
    else copy["userData"] = marker;
    return copy;
}

export const SERVER: ResourceDef = {
    cmd: "server",
    noun: "server",
    plural: "servers",
    listCommand: "server list",
    describeCommand: "server describe",
    service: "IaaS (servers)",
    ref: "id-or-name",
    refLabel: "<id|name>",
    fields: SERVER_FIELDS,
    row: (s) => ({
        id: idOf(s),
        name: str(s["name"]),
        status: orDash(s["status"]),
        machine_type: orDash(s["machineType"]),
    }),
    sortKey: (s) => str(s["name"]),
    summarize: (items) => {
        const status = tally(items.map((s) => str(s["status"])));
        return { fields: { status }, short: status };
    },
    detail: (s) => ({
        id: idOf(s),
        name: str(s["name"]),
        status: orDash(s["status"]),
        power_status: orDash(s["powerStatus"]),
        machine_type: orDash(s["machineType"]),
        availability_zone: orDash(s["availabilityZone"]),
        image_id: orDash(s["imageId"]),
        boot_volume: orDash(dig(s, "bootVolume", "id")),
        keypair: orDash(s["keypairName"]),
        ...(str(s["errorMessage"]) ? { error: str(s["errorMessage"]) } : {}),
        nics: arr(s["nics"]).map((raw) => {
            const nic = obj(raw);
            return {
                network: orDash(str(nic["networkName"]) || str(nic["networkId"])),
                ipv4: orDash(nic["ipv4"]),
                public_ip: orDash(nic["publicIp"]),
                security_groups: arr(nic["securityGroups"]).length,
            };
        }),
        volumes: joined(s["volumes"]),
        security_groups: joined(s["securityGroups"]),
        labels: formatLabels(s["labels"]),
        user_data: userDataMarker(s["userData"]) ?? "none",
        created_at: orDash(s["createdAt"]),
        launched_at: orDash(s["launchedAt"]),
        updated_at: orDash(s["updatedAt"]),
    }),
    full: serverFull,
    showHelp: (_s, c) => [
        `Run \`stackit-axi volume list${c.carry}\` for the volumes`,
        `Run \`stackit-axi security-group list${c.carry}\` for the security groups`,
    ],
};

export const VOLUME: ResourceDef = {
    cmd: "volume",
    noun: "volume",
    plural: "volumes",
    listCommand: "volume list",
    describeCommand: "volume describe",
    service: "IaaS (volumes)",
    ref: "id-or-name",
    refLabel: "<id|name>",
    fields: VOLUME_FIELDS,
    row: (v) => ({
        id: idOf(v),
        name: orDash(v["name"]),
        size_gb: num(v["size"]) ?? null,
        server: str(v["serverId"]) || "detached",
    }),
    sortKey: (v) => str(v["name"]),
    summarize: (items): Summary => {
        const gb = items.reduce((sum, v) => sum + (num(v["size"]) ?? 0), 0);
        const detached = items.filter((v) => str(v["serverId"]) === "").length;
        return {
            fields: { total_gb: gb, attachment: `${items.length - detached} attached; ${detached} detached` },
            short: `${gb} GB; ${detached} detached`,
        };
    },
    detail: (v) => ({
        id: idOf(v),
        name: orDash(v["name"]),
        size_gb: num(v["size"]) ?? null,
        status: orDash(v["status"]),
        server: str(v["serverId"]) || "detached",
        performance_class: orDash(v["performanceClass"]),
        availability_zone: orDash(v["availabilityZone"]),
        bootable: v["bootable"] === true,
        encrypted: v["encrypted"] === true,
        source: str(dig(v, "source", "type")) ? `${str(dig(v, "source", "type"))} ${str(dig(v, "source", "id"))}` : "-",
        description: orDash(v["description"]),
        labels: formatLabels(v["labels"]),
        created_at: orDash(v["createdAt"]),
        updated_at: orDash(v["updatedAt"]),
    }),
    showHelp: (v, c) =>
        str(v["serverId"])
            ? [`Run \`stackit-axi server show ${shellQuote(str(v["serverId"]))}${c.carry}\``]
            : [`Run \`stackit-axi volume list${c.carry}\``],
};

export const NETWORK: ResourceDef = {
    cmd: "network",
    noun: "network",
    plural: "networks",
    listCommand: "network list",
    describeCommand: "network describe",
    service: "IaaS (networks)",
    ref: "id-or-name",
    refLabel: "<id|name>",
    fields: NETWORK_FIELDS,
    row: (n) => ({
        id: idOf(n),
        name: str(n["name"]),
        prefixes: joined(dig(n, "ipv4", "prefixes")),
        status: orDash(n["status"]),
    }),
    sortKey: (n) => str(n["name"]),
    detail: (n) => ({
        id: idOf(n),
        name: str(n["name"]),
        status: orDash(n["status"]),
        ipv4_prefixes: joined(dig(n, "ipv4", "prefixes")),
        ipv4_gateway: orDash(dig(n, "ipv4", "gateway")),
        nameservers: joined(dig(n, "ipv4", "nameservers")),
        public_ip: orDash(dig(n, "ipv4", "publicIp")),
        ipv6_prefixes: joined(dig(n, "ipv6", "prefixes")),
        routed: n["routed"] === true,
        dhcp: n["dhcp"] === true,
        routing_table_id: orDash(n["routingTableId"]),
        labels: formatLabels(n["labels"]),
        created_at: orDash(n["createdAt"]),
        updated_at: orDash(n["updatedAt"]),
    }),
    showHelp: (_n, c) => [`Run \`stackit-axi server list${c.carry}\` for the servers`],
};

export const NETWORK_HELP = resourceHelp(
    "network",
    "<id|name>",
    "prefixes are the IPv4 prefixes of the network.",
    NETWORK_FIELDS,
    ["stackit-axi network list", "stackit-axi network show backend"],
);

export const PUBLIC_IP: ResourceDef = {
    cmd: "public-ip",
    noun: "public IP",
    plural: "public_ips",
    listCommand: "public-ip list",
    describeCommand: "public-ip describe",
    service: "IaaS (public IPs)",
    ref: "id",
    refLabel: "<id>",
    fields: PUBLIC_IP_FIELDS,
    row: (p) => ({ id: idOf(p), ip: orDash(p["ip"]), attached_to: str(p["networkInterface"]) || "unassigned" }),
    sortKey: (p) => ipSortKey(str(p["ip"])),
    summarize: (items) => {
        const unassigned = items.filter((p) => str(p["networkInterface"]) === "").length;
        return { fields: { unassigned }, short: `${unassigned} unassigned` };
    },
    detail: (p) => ({
        id: idOf(p),
        ip: orDash(p["ip"]),
        attached_to: str(p["networkInterface"]) || "unassigned",
        labels: formatLabels(p["labels"]),
    }),
    showHelp: (_p, c) => [
        `Run \`stackit-axi server list${c.carry}\` for the servers`,
        `Run \`stackit-axi network list${c.carry}\` for the networks`,
    ],
};

function portRange(rule: Json): string {
    const min = num(dig(rule, "portRange", "min"));
    const max = num(dig(rule, "portRange", "max"));
    return min === undefined && max === undefined ? "any" : `${min ?? max ?? ""}-${max ?? min ?? ""}`;
}

function ruleRow(rule: Json): Json {
    return {
        id: orDash(rule["id"]),
        direction: orDash(rule["direction"]),
        ethertype: orDash(rule["ethertype"]),
        protocol: str(dig(rule, "protocol", "name")) || "any",
        port_range: portRange(rule),
        remote: str(rule["ipRange"]) || str(rule["remoteSecurityGroupId"]) || "any",
    };
}

export const SECURITY_GROUP: ResourceDef = {
    cmd: "security-group",
    noun: "security group",
    plural: "security_groups",
    listCommand: "security-group list",
    describeCommand: "security-group describe",
    service: "IaaS (security groups)",
    ref: "id-or-name",
    refLabel: "<id|name>",
    fields: SECURITY_GROUP_FIELDS,
    row: (g) => ({
        id: idOf(g),
        name: str(g["name"]),
        rules: arr(g["rules"]).length,
        stateful: g["stateful"] === true,
    }),
    sortKey: (g) => str(g["name"]),
    detail: (g) => ({
        id: idOf(g),
        name: str(g["name"]),
        stateful: g["stateful"] === true,
        description: orDash(g["description"]),
        labels: formatLabels(g["labels"]),
        created_at: orDash(g["createdAt"]),
        updated_at: orDash(g["updatedAt"]),
        rules: arr(g["rules"]).length === 0 ? "none" : arr(g["rules"]).map((r) => ruleRow(obj(r))),
    }),
    showHelp: (_g, c) => [`Run \`stackit-axi server list${c.carry}\` for the servers`],
};
