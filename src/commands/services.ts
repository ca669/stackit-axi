import { arr, dig, type Json, num, obj, orDash, str, tally } from "../render.js";
import { formatLabels, idOf, joined, resourceHelp, type ResourceDef } from "../resources.js";

const TIME_OF_DAY = /^\d{4}-\d{2}-\d{2}T((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d(?:\.\d+)?)?Z$/;

/** The API returns the window as a time of day on a placeholder date (`0000-01-01T04:00:00Z`). */
function maintenanceWindow(start: string, end: string): string {
    if (start === "") return "-";
    const from = TIME_OF_DAY.exec(start)?.[1];
    if (end === "") return from === undefined ? start : `from ${from} UTC`;
    const to = TIME_OF_DAY.exec(end)?.[1];
    return from !== undefined && to !== undefined ? `${from}-${to} UTC` : `${start} - ${end}`;
}

const SKE_FIELDS = ["extensions", "hibernation", "kubernetes", "maintenance", "name", "network", "nodepools", "status"];
/** `postgresflex instance list` items carry only these keys (v1 models: `status`, v3 models: `isDeletable`, `state`). */
const POSTGRESFLEX_FIELDS = ["id", "isDeletable", "name", "state", "status"];
export const BUCKET_FIELDS = ["name", "region", "urlPathStyle", "urlVirtualHostedStyle"];

export const SKE: ResourceDef = {
    cmd: "ske",
    noun: "SKE cluster",
    plural: "clusters",
    listCommand: "ske cluster list",
    describeCommand: "ske cluster describe",
    service: "SKE",
    ref: "name",
    refLabel: "<cluster-name>",
    fields: SKE_FIELDS,
    wrappers: ["cluster"],
    row: (c) => ({
        name: str(c["name"]),
        state: orDash(dig(c, "status", "aggregated")),
        version: orDash(dig(c, "kubernetes", "version")),
        nodepools: arr(c["nodepools"]).length,
    }),
    sortKey: (c) => str(c["name"]),
    summarize: (items) => ({ fields: {}, short: tally(items.map((c) => str(dig(c, "status", "aggregated")))) }),
    detail: (c) => {
        const errors = arr(dig(c, "status", "errors")).map((e) => {
            const error = obj(e);
            return `${str(error["code"])}: ${str(error["message"])}`;
        });
        const window = obj(dig(c, "maintenance", "timeWindow"));
        return {
            name: str(c["name"]),
            state: orDash(dig(c, "status", "aggregated")),
            version: orDash(dig(c, "kubernetes", "version")),
            hibernated: dig(c, "status", "hibernated") === true,
            maintenance_window: maintenanceWindow(str(window["start"]), str(window["end"])),
            egress_address_ranges: joined(dig(c, "status", "egressAddressRanges")),
            created_at: orDash(dig(c, "status", "creationTime")),
            ...(errors.length > 0 ? { errors } : {}),
            nodepools: arr(c["nodepools"]).map((p) => {
                const pool = obj(p);
                const image = obj(dig(pool, "machine", "image"));
                return {
                    name: str(pool["name"]),
                    machine_type: orDash(dig(pool, "machine", "type")),
                    image: str(image["name"]) ? `${str(image["name"])} ${str(image["version"])}`.trim() : "-",
                    min: num(pool["minimum"]) ?? null,
                    max: num(pool["maximum"]) ?? null,
                    zones: joined(pool["availabilityZones"]),
                };
            }),
        };
    },
    showHelp: (_i, c) => [`Run \`stackit-axi ske list${c.carry}\``],
};

export const SKE_HELP = resourceHelp(
    "ske",
    "<cluster-name>",
    "Wraps `stackit ske cluster list|describe`; clusters are addressed by name.",
    SKE_FIELDS,
    ["stackit-axi ske list", "stackit-axi ske show my-cluster", "stackit-axi ske show my-cluster --full"],
);

/** v3 models call it `state`, v1 models `status`. */
function postgresflexState(i: Json): unknown {
    return i["state"] ?? i["status"];
}

/** v1: `"<cpu> CPU / <memory> GB RAM"`, else the v1 `flavor.id`, else the v3 `flavorId`. */
function postgresflexFlavor(i: Json): string {
    const flavor = obj(i["flavor"]);
    const cpu = num(flavor["cpu"]);
    const memory = num(flavor["memory"]);
    if (cpu !== undefined || memory !== undefined) return `${cpu ?? "?"} CPU / ${memory ?? "?"} GB RAM`;
    return orDash(str(flavor["id"]) || i["flavorId"]);
}

export const POSTGRESFLEX: ResourceDef = {
    cmd: "postgresflex",
    noun: "PostgreSQL Flex instance",
    plural: "instances",
    listCommand: "postgresflex instance list",
    describeCommand: "postgresflex instance describe",
    service: "PostgreSQL Flex",
    ref: "id-or-name",
    refLabel: "<id|name>",
    fields: POSTGRESFLEX_FIELDS,
    wrappers: ["instance"],
    /** The stackit CLI (since 0.69) returns at most 100 instances. */
    cliCap: 100,
    row: (i) => ({ id: idOf(i), name: str(i["name"]), state: orDash(postgresflexState(i)) }),
    sortKey: (i) => str(i["name"]),
    summarize: (items) => ({ fields: {}, short: tally(items.map((i) => str(postgresflexState(i)))) }),
    detail: (i) => {
        const storage = obj(i["storage"]);
        const network = obj(i["network"]);
        const write = obj(dig(i, "connectionInfo", "write"));
        const host = str(write["host"]);
        const port = num(write["port"]);
        const retentionDays = num(i["retentionDays"]);
        const kekKeyId = str(dig(i, "encryption", "kekKeyId"));
        const replicas = num(i["replicas"]);
        return {
            id: idOf(i),
            name: str(i["name"]),
            state: orDash(postgresflexState(i)),
            version: orDash(i["version"]),
            flavor: postgresflexFlavor(i),
            storage:
                str(storage["class"]) || num(storage["size"]) !== undefined
                    ? `${orDash(storage["class"])} ${num(storage["size"]) ?? "?"} GB`
                    : "-",
            ...(replicas === undefined ? {} : { replicas }),
            acl: joined(Array.isArray(network["acl"]) ? network["acl"] : dig(i, "acl", "items")),
            access_scope: orDash(network["accessScope"]),
            endpoint: host === "" ? "-" : `${host}${port === undefined ? "" : `:${port}`}`,
            retention_days: retentionDays ?? null,
            backup_schedule: orDash(i["backupSchedule"]),
            encryption: kekKeyId === "" ? "-" : `kms key ${kekKeyId}`,
            labels: formatLabels(i["labels"]),
        };
    },
    showHelp: (_i, c) => [`Run \`stackit-axi postgresflex list${c.carry}\``],
};

export const POSTGRESFLEX_HELP = resourceHelp(
    "postgresflex",
    "<id|name>",
    "Wraps `stackit postgresflex instance list|describe`; show highlights state, version, flavor, storage, ACL and endpoint.",
    POSTGRESFLEX_FIELDS,
    ["stackit-axi postgresflex list", "stackit-axi postgresflex show orders-db"],
);

export const OBJECT_STORAGE: ResourceDef = {
    cmd: "object-storage",
    noun: "bucket",
    plural: "buckets",
    listCommand: "object-storage bucket list",
    describeCommand: "object-storage bucket describe",
    service: "Object Storage",
    ref: "name",
    refLabel: "<bucket>",
    fields: BUCKET_FIELDS,
    wrappers: ["bucket"],
    row: (b) => ({ name: str(b["name"]), region: orDash(b["region"]), url: orDash(b["urlVirtualHostedStyle"]) }),
    sortKey: (b) => str(b["name"]),
    detail: (b) => ({
        name: str(b["name"]),
        region: orDash(b["region"]),
        url_virtual_hosted: orDash(b["urlVirtualHostedStyle"]),
        url_path_style: orDash(b["urlPathStyle"]),
    }),
    showHelp: (_i, c) => [`Run \`stackit-axi object-storage list${c.carry}\``],
};

/** Secrets Manager instance fields that may be shown; everything else the CLI returns is dropped. */
const SECRETS_MANAGER_FIELDS = [
    "id",
    "name",
    "state",
    "secretCount",
    "secretsEngine",
    "apiUrl",
    "creationStartDate",
    "creationFinishedDate",
    "updateStartDate",
    "updateFinishedDate",
] as const;
/** What `--fields` may add for Secrets Manager: whitelisted keys only. */
const SECRETS_MANAGER_LIST_FIELDS: readonly string[] = [...SECRETS_MANAGER_FIELDS, "kmsKey", "acls"];
const KMS_KEY_FIELDS = ["keyId", "keyRingId", "keyVersion", "serviceAccountEmail"] as const;

function pickPrimitive(source: Json, keys: readonly string[]): Json {
    const picked: Json = {};
    for (const key of keys) {
        const value = source[key];
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") picked[key] = value;
    }
    return picked;
}

/** The strict whitelist view of one instance, also used for `--full`. */
function secretsManagerWhitelist(item: Json): Json {
    const picked = pickPrimitive(item, SECRETS_MANAGER_FIELDS);
    if ("kmsKey" in item) picked["kmsKey"] = pickPrimitive(obj(item["kmsKey"]), KMS_KEY_FIELDS);
    if ("acls" in item) picked["acls"] = arr(item["acls"]).map((a) => pickPrimitive(obj(a), ["id", "cidr"]));
    return picked;
}

export const SECRETS_MANAGER: ResourceDef = {
    cmd: "secrets-manager",
    noun: "Secrets Manager instance",
    plural: "instances",
    listCommand: "secrets-manager instance list",
    describeCommand: "secrets-manager instance describe",
    service: "Secrets Manager",
    ref: "id-or-name",
    refLabel: "<id|name>",
    fields: SECRETS_MANAGER_LIST_FIELDS,
    fieldSource: secretsManagerWhitelist,
    wrappers: ["instance"],
    row: (i) => ({
        id: idOf(i),
        name: str(i["name"]),
        state: orDash(i["state"]),
        secrets: num(i["secretCount"]) ?? null,
    }),
    sortKey: (i) => str(i["name"]),
    detail: (i) => {
        const safe = secretsManagerWhitelist(i);
        const kms = obj(safe["kmsKey"]);
        return {
            id: str(safe["id"]),
            name: str(safe["name"]),
            state: orDash(safe["state"]),
            secret_count: num(safe["secretCount"]) ?? null,
            secrets_engine: orDash(safe["secretsEngine"]),
            api_url: orDash(safe["apiUrl"]),
            kms_key: str(kms["keyId"])
                ? `${str(kms["keyRingId"])}/${str(kms["keyId"])} v${num(kms["keyVersion"]) ?? "?"}`
                : "-",
            created_at: orDash(safe["creationFinishedDate"]),
            updated_at: orDash(safe["updateFinishedDate"]),
            acls: arr(safe["acls"]).length === 0 ? "none" : arr(safe["acls"]).map(obj),
        };
    },
    full: secretsManagerWhitelist,
    showHelp: (_i, c) => [`Run \`stackit-axi secrets-manager list${c.carry}\``],
};

export const SECRETS_MANAGER_HELP = resourceHelp(
    "secrets-manager",
    "<id|name>",
    "Instance metadata only (whitelisted fields and ACLs, also with --full); secret values and users are never read.",
    SECRETS_MANAGER_LIST_FIELDS,
    ["stackit-axi secrets-manager list", "stackit-axi secrets-manager show app-secrets"],
);
