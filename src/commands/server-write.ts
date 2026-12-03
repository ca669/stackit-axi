// Server power actions, create and delete; the POWER table follows hetzner-axi (MIT).
import { accessSync, constants, statSync } from "node:fs";
import { resolve } from "node:path";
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
import {
    CONTEXT_FLAGS,
    contextFlags,
    isUuid,
    requireProject,
    resolveContext,
    type ResolvedContext,
} from "../context.js";
import { usageError } from "../errors.js";
import { arr, block, helpBlock, type Json, obj, orDash, out, shellQuote, str } from "../render.js";
import { fetchList, findOne, formatLabels, idOf, resourceHelp, type WriteHandler } from "../resources.js";
import { runStackit } from "../stackit.js";
import {
    assertUnmanaged,
    CONFIRM_FLAG,
    currentStateHelp,
    LABEL_FLAG,
    labelsArg,
    named,
    parseLabels,
    passable,
    preview,
    rerunCommand,
    runWrite,
    showCommand,
    showHint,
    timeoutOption,
    WAIT_FLAGS,
    waitSeconds,
    waitSwitches,
    waitText,
    waitTimeoutHelp,
} from "../write.js";
import { NETWORK, SECURITY_GROUP, SERVER, SERVER_FIELDS, VOLUME } from "./iaas.js";

type PowerAction = "start" | "stop" | "reboot" | "deallocate";

interface Power {
    /** Previews until `--confirm` is given; without it the action runs directly and refuses `--confirm`. */
    confirm: boolean;
    /** Takes `--no-wait`/`--wait` (the stackit command supports `--async`). */
    wait: boolean;
    /** The server is already where the action would bring it. */
    noop: (status: string, power: string) => boolean;
    /** The states the action runs from. */
    runs: (status: string, power: string) => boolean;
    /** What the preview says the action does. */
    effect?: (hard: boolean) => string;
}

/** A stopped server is INACTIVE in the IaaS API; STOPPED is accepted defensively. */
function isStopped(status: string): boolean {
    return status === "INACTIVE" || status === "STOPPED";
}

/** Server states that end on their own; any other state an action cannot run from needs a look first. */
const TRANSITIONAL = new Set([
    "BACKING-UP",
    "CREATING",
    "DEALLOCATING",
    "DELETING",
    "MIGRATING",
    "REBOOT",
    "REBOOTING",
    "REBUILD",
    "REBUILDING",
    "RESCUING",
    "RESIZING",
    "RESTORING",
    "SNAPSHOTTING",
    "STARTING",
    "STOPPING",
    "UNRESCUING",
    "UPDATING",
]);

const POWER: Readonly<Record<PowerAction, Power>> = {
    start: {
        confirm: false,
        wait: true,
        noop: (status, power) => status === "ACTIVE" && power === "RUNNING",
        runs: (status) => isStopped(status) || status === "DEALLOCATED" || status === "ACTIVE",
    },
    stop: {
        confirm: true,
        wait: true,
        noop: (status) => isStopped(status) || status === "DEALLOCATED",
        runs: (status) => status === "ACTIVE",
        effect: () => "stops the server; volumes, IPs and the machine stay allocated (deallocate releases the machine)",
    },
    reboot: {
        confirm: true,
        wait: false,
        noop: () => false,
        // Any power state: a hard reboot is the remedy for a crashed guest.
        runs: (status) => status === "ACTIVE",
        effect: (hard) =>
            hard ? "hard reboot like pressing reset - unsaved data may be lost" : "soft reboot: the OS restarts",
    },
    deallocate: {
        confirm: true,
        wait: true,
        noop: (status) => status === "DEALLOCATED",
        runs: (status) => status === "ACTIVE" || isStopped(status),
        effect: () =>
            "shuts the server down and releases its machine (CPU and RAM); volumes and IPs are kept; start allocates it again, which fails if the machine type has no capacity",
    },
};

const HARD_FLAG: FlagSpec = { name: "--hard", boolean: true };

async function serverPower(action: PowerAction, args: string[]): Promise<string> {
    const command = `stackit-axi server ${action}`;
    const spec = POWER[action];
    const specs: FlagSpec[] = [
        ...CONTEXT_FLAGS,
        ...(spec.confirm ? [CONFIRM_FLAG] : []),
        ...(spec.wait ? WAIT_FLAGS : []),
        ...(action === "reboot" ? [HARD_FLAG] : []),
    ];
    const parsed = parseArgs(args, specs, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, `${command} <id|name>${spec.confirm ? " --confirm" : ""}`);
    const seconds = spec.wait ? waitSeconds(parsed) : 0;
    const hard = bool(parsed, "--hard");
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const server = await findOne(SERVER, ref, context, project);
    assertUnmanaged("server", server);
    const name = str(server["name"]);
    const id = idOf(server);
    const status = str(server["status"]);
    const power = str(server["powerStatus"]);
    const state = `${orDash(status)} (power ${orDash(power)})`;
    const show = showHint("server", id, context);
    if (spec.noop(status, power)) {
        const result = action === "start" ? "already running (no-op)" : `already ${status} (no-op)`;
        return out(block({ server: name, status: state, result }), helpBlock([show]));
    }
    if (!spec.runs(status, power)) {
        if (action === "reboot" && (isStopped(status) || status === "DEALLOCATED")) {
            throw usageError(`${name} is ${status}; reboot needs a running server`, [
                `Run \`stackit-axi server start ${shellQuote(id)}${context.carry}\``,
            ]);
        }
        if (TRANSITIONAL.has(status)) throw usageError(`${name} is ${status}; retry once the current action finished`);
        throw usageError(`${name} is ${orDash(status)}; ${action} is not possible in this state`, [show]);
    }
    if (spec.confirm && !bool(parsed, "--confirm")) {
        return preview(
            { server: name, id, status: state, action, effect: spec.effect?.(hard) ?? "" },
            rerunCommand(command, args, specs, [id]),
        );
    }
    // start has no prompt; reboot does not wait (the stackit CLI has no --async for it).
    const switches =
        action === "reboot"
            ? ["--assume-yes", ...(hard ? ["--hard"] : [])]
            : [...(spec.confirm ? ["--assume-yes"] : []), ...waitSwitches(seconds)];
    await runWrite({
        command: `server ${action}`,
        positionals: [id],
        switches,
        project,
        region: context.region,
        ...timeoutOption(seconds),
        failure: {
            service: SERVER.service,
            target: `server '${id}'`,
            listCommand: `stackit-axi server list${context.carry}`,
            timeoutHelp: waitTimeoutHelp(showCommand("server", id, context)),
            conflictHelp: currentStateHelp("server", id, context),
        },
    });
    const result = action === "reboot" ? "reboot requested" : waitText(action, seconds);
    const note = action === "start" && status === "DEALLOCATED" ? { note: "compute was allocated again" } : {};
    return out(block({ server: name, id, result, ...note }), helpBlock([show]));
}

const SERVER_NAME = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,61}[A-Za-z0-9])?$/;

const CREATE_FLAGS: readonly FlagSpec[] = [
    { name: "--name" },
    { name: "--machine-type" },
    { name: "--image" },
    { name: "--boot-volume" },
    { name: "--boot-volume-size" },
    { name: "--boot-volume-performance-class" },
    { name: "--delete-boot-volume-with-server", boolean: true },
    { name: "--network" },
    { name: "--security-group", repeatable: true },
    { name: "--keypair" },
    { name: "--availability-zone" },
    LABEL_FLAG,
    { name: "--user-data-file" },
];

/** The absolute path and size of a readable regular file; its content is never read. */
function userDataFile(path: string): { path: string; bytes: number } {
    const absolute = resolve(path);
    // The stackit CLI strips quotes around an `@path` value, so such a path would name another file.
    if ([path, absolute].some((p) => /^['"]|['"]$/.test(p))) {
        throw usageError(`--user-data-file '${path}' may not start or end with a quote`);
    }
    try {
        const stats = statSync(absolute);
        if (!stats.isFile()) throw new Error("not a regular file");
        accessSync(absolute, constants.R_OK);
        return { path: absolute, bytes: stats.size };
    } catch {
        throw usageError(`--user-data-file '${path}' is not a readable regular file`);
    }
}

/** Where the server boots from, as the flags give it. */
type BootSource =
    | { image: string; size: number; performanceClass: string | undefined; deleteWithServer: boolean }
    | { volumeRef: string };

/** `server create` flags, validated before any StackIT call. */
interface CreateRequest {
    name: string;
    machineType: string;
    source: BootSource;
    networkRef: string;
    groupRefs: string[];
    keypair: string | undefined;
    zone: string | undefined;
    labels: Record<string, string>;
    userData: { path: string; bytes: number } | undefined;
    seconds: number;
}

/** The resolved boot source as the stackit CLI takes it, and how the preview describes it. */
interface Boot {
    type: "image" | "volume";
    id: string;
    text: string;
}

function optionalPassable(parsed: ParsedArgs, name: string): string | undefined {
    const value = flag(parsed, name);
    return value === undefined ? undefined : passable(name, value);
}

function parseCreate(parsed: ParsedArgs, command: string, usage: string): CreateRequest {
    expectPositionals(parsed, 0, 0, usage);
    const help = [`Run \`${command} --help\``];
    const name = requireFlag(parsed, "--name", usage);
    if (!SERVER_NAME.test(name)) {
        throw usageError(
            `invalid server name '${name}' - use 1-63 letters, digits, '.' or '-', starting and ending with a letter or digit`,
        );
    }
    const machineType = passable("--machine-type", requireFlag(parsed, "--machine-type", usage));
    const imageId = flag(parsed, "--image");
    const bootVolumeRef = flag(parsed, "--boot-volume");
    if ((imageId === undefined) === (bootVolumeRef === undefined)) {
        throw usageError("give exactly one of --image and --boot-volume", help);
    }
    const performanceClass = optionalPassable(parsed, "--boot-volume-performance-class");
    const deleteWithServer = bool(parsed, "--delete-boot-volume-with-server");
    let source: BootSource;
    if (imageId === undefined) {
        const imageOnly = [
            flag(parsed, "--boot-volume-size") === undefined ? "" : "--boot-volume-size",
            performanceClass === undefined ? "" : "--boot-volume-performance-class",
            deleteWithServer ? "--delete-boot-volume-with-server" : "",
        ].filter(Boolean);
        if (imageOnly.length > 0) throw usageError(`${imageOnly.join(", ")} can only be used with --image`, help);
        source = { volumeRef: bootVolumeRef ?? "" };
    } else {
        if (!isUuid(imageId)) throw usageError(`invalid image ID '${imageId}' - expected a UUID`, help);
        requireFlag(parsed, "--boot-volume-size", usage);
        const size = intFlag(parsed, "--boot-volume-size", 0, { min: 1, max: 10000 });
        source = { image: imageId, size, performanceClass, deleteWithServer };
    }
    const networkRef = requireFlag(parsed, "--network", usage);
    const labels = parseLabels(flags(parsed, "--label"));
    const dataPath = flag(parsed, "--user-data-file");
    return {
        name,
        machineType,
        source,
        networkRef,
        groupRefs: flags(parsed, "--security-group"),
        keypair: optionalPassable(parsed, "--keypair"),
        zone: optionalPassable(parsed, "--availability-zone"),
        labels,
        userData: dataPath === undefined ? undefined : userDataFile(dataPath),
        seconds: waitSeconds(parsed),
    };
}

/** The image (described for its name) or the detached, bootable volume the server boots from. */
async function resolveBoot(source: BootSource, context: ResolvedContext, project: string): Promise<Boot> {
    if ("image" in source) {
        const image = obj(
            await runStackit({
                command: "image describe",
                positionals: [source.image],
                project,
                region: context.region,
                failure: { service: SERVER.service, target: `image '${source.image}'` },
            }),
        );
        const delivery = source.deleteWithServer ? "deleted with the server" : "kept after the server is deleted";
        return {
            type: "image",
            id: source.image,
            text: `image ${named(str(image["name"]), source.image)}, ${source.size} GB, ${source.performanceClass ?? "default class"}, ${delivery}`,
        };
    }
    const volume = await findOne(VOLUME, source.volumeRef, context, project);
    assertUnmanaged("volume", volume);
    const volumeName = orDash(named(str(volume["name"]), idOf(volume)));
    if (str(volume["serverId"]) !== "") {
        throw usageError(`volume ${volumeName} is attached to a server; the boot volume must be detached`, [
            showHint("volume", idOf(volume), context),
        ]);
    }
    if (volume["bootable"] !== true) throw usageError(`volume ${volumeName} is not bootable`);
    return { type: "volume", id: idOf(volume), text: `volume ${volumeName}` };
}

function createPreview(request: CreateRequest, boot: Boot, network: Json, groups: readonly Json[]): Json {
    return {
        name: request.name,
        machine_type: request.machineType,
        boot: boot.text,
        network: named(str(network["name"]), idOf(network)),
        security_groups: groups.length === 0 ? "default" : groups.map((g) => str(g["name"])).join(", "),
        keypair: request.keypair ?? "none - no SSH key is installed",
        availability_zone: request.zone ?? "chosen by StackIT",
        ...(labelsArg(request.labels) === undefined ? {} : { labels: formatLabels(request.labels) }),
        ...(request.userData === undefined
            ? {}
            : { user_data: `${request.userData.path} (${request.userData.bytes} bytes, not shown)` }),
    };
}

async function executeCreate(
    request: CreateRequest,
    boot: Boot,
    network: Json,
    groups: readonly Json[],
    context: ResolvedContext,
    project: string,
    command: string,
): Promise<string> {
    const { name, source, seconds, userData } = request;
    const labelValue = labelsArg(request.labels);
    const groupIds = groups.map(idOf).join(",");
    const performanceClass = "image" in source ? source.performanceClass : undefined;
    const deleteWithServer = "image" in source && source.deleteWithServer;
    const created = await runWrite({
        command: "server create",
        flags: {
            "--name": name,
            "--machine-type": request.machineType,
            "--boot-volume-source-type": boot.type,
            "--boot-volume-source-id": boot.id,
            ...("image" in source ? { "--boot-volume-size": String(source.size) } : {}),
            ...(performanceClass === undefined ? {} : { "--boot-volume-performance-class": performanceClass }),
            "--network-id": idOf(network),
            ...(groupIds === "" ? {} : { "--security-groups": groupIds }),
            ...(request.keypair === undefined ? {} : { "--keypair-name": request.keypair }),
            ...(request.zone === undefined ? {} : { "--availability-zone": request.zone }),
            ...(labelValue === undefined ? {} : { "--labels": labelValue }),
            ...(userData === undefined ? {} : { "--user-data": `@${userData.path}` }),
        },
        switches: [
            "--assume-yes",
            ...(deleteWithServer ? ["--boot-volume-delete-on-termination"] : []),
            ...waitSwitches(seconds),
        ],
        project,
        region: context.region,
        ...timeoutOption(seconds),
        failure: {
            service: SERVER.service,
            badRequestHelp: [`Run \`${command} --help\``],
            timeoutHelp: waitTimeoutHelp(showCommand("server", name, context)),
        },
    });
    const id = str(obj(created)["id"]);
    const result = waitText("create", seconds);
    if (id === "") return out(block({ server: name, result }), helpBlock([showHint("server", name, context)]));
    return out(block({ server: name, id, result }), helpBlock([showHint("server", id, context)]));
}

async function serverCreate(args: string[]): Promise<string> {
    const command = "stackit-axi server create";
    const usage = `${command} --name <name> --machine-type <type> (--image <image-id> --boot-volume-size <GB> | --boot-volume <id|name>) --network <id|name> [flags] [--confirm]`;
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, ...CREATE_FLAGS, CONFIRM_FLAG, ...WAIT_FLAGS];
    const parsed = parseArgs(args, specs, command);
    const request = parseCreate(parsed, command, usage);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const existing = (await fetchList(SERVER, context, project)).find((s) => str(s["name"]) === request.name);
    if (existing !== undefined) {
        const id = idOf(existing);
        return out(
            block({ server: request.name, id, status: orDash(existing["status"]), result: "already exists (no-op)" }),
            helpBlock([showHint("server", id, context)]),
        );
    }
    const network = await findOne(NETWORK, request.networkRef, context, project);
    const groups: Json[] = [];
    for (const ref of request.groupRefs) {
        const group = await findOne(SECURITY_GROUP, ref, context, project);
        assertUnmanaged("security group", group);
        groups.push(group);
    }
    const boot = await resolveBoot(request.source, context, project);
    if (request.keypair !== undefined) {
        await runStackit({
            command: "key-pair describe",
            positionals: [request.keypair],
            project,
            region: context.region,
            failure: { service: SERVER.service, target: `keypair '${request.keypair}'` },
        });
    }
    if (!bool(parsed, "--confirm")) {
        return preview(createPreview(request, boot, network, groups), rerunCommand(command, args, specs), [
            "Billing starts when the server is created",
        ]);
    }
    return executeCreate(request, boot, network, groups, context, project, command);
}

async function serverDelete(args: string[]): Promise<string> {
    const command = "stackit-axi server delete";
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG, ...WAIT_FLAGS];
    const parsed = parseArgs(args, specs, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, `${command} <id|name> --confirm`);
    const seconds = waitSeconds(parsed);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const server = await findOne(SERVER, ref, context, project);
    assertUnmanaged("server", server);
    const name = str(server["name"]);
    const id = idOf(server);
    const list = `stackit-axi server list${context.carry}`;
    if (!bool(parsed, "--confirm")) {
        const boot = obj(server["bootVolume"]);
        const bootId = str(boot["id"]);
        const attached = arr(server["volumes"]).map(str).filter(Boolean);
        const others = attached.filter((volume) => volume !== bootId);
        const names = new Map<string, string>();
        if (bootId !== "" || others.length > 0) {
            for (const volume of await fetchList(VOLUME, context, project))
                names.set(idOf(volume), str(volume["name"]));
        }
        const label = (volumeId: string): string => named(names.get(volumeId) ?? "", volumeId);
        const publicIps = [
            ...new Set(
                arr(server["nics"])
                    .map((nic) => str(obj(nic)["publicIp"]))
                    .filter(Boolean),
            ),
        ];
        return preview(
            {
                server: name,
                id,
                status: `${orDash(server["status"])} (power ${orDash(server["powerStatus"])})`,
                effect: "deletes the server permanently",
                ...(bootId === ""
                    ? {}
                    : {
                          boot_volume: `${label(bootId)} - ${boot["deleteOnTermination"] === true ? "deleted with the server" : "kept (detached)"}`,
                      }),
                volumes:
                    others.length === 0
                        ? "none"
                        : `${others.map(label).join(", ")} - detached and kept, unless they were attached with --delete-on-termination`,
                public_ips: publicIps.length === 0 ? "none" : `${publicIps.join(", ")} - not deleted`,
            },
            rerunCommand(command, args, specs, [id]),
        );
    }
    await runWrite({
        command: "server delete",
        positionals: [id],
        switches: ["--assume-yes", ...waitSwitches(seconds)],
        project,
        region: context.region,
        ...timeoutOption(seconds),
        failure: {
            service: SERVER.service,
            target: `server '${id}'`,
            listCommand: list,
            timeoutHelp: waitTimeoutHelp(showCommand("server", id, context)),
            conflictHelp: [`Run \`${list}\` to see the current state`],
        },
    });
    return out(block({ server: name, id, result: waitText("delete", seconds) }), helpBlock([`Run \`${list}\``]));
}

export const SERVER_WRITES: Readonly<Record<string, WriteHandler>> = {
    start: (args) => serverPower("start", args),
    stop: (args) => serverPower("stop", args),
    reboot: (args) => serverPower("reboot", args),
    deallocate: (args) => serverPower("deallocate", args),
    create: serverCreate,
    delete: serverDelete,
};

export const SERVER_HELP = resourceHelp(
    "server",
    "<id|name>",
    "show never prints user data (cloud-init may hold secrets); it says only whether it is present.",
    SERVER_FIELDS,
    [
        "stackit-axi server list",
        "stackit-axi server show web-1",
        "stackit-axi server list --project <project-id> --limit 200",
    ],
    {
        subcommands: [
            "start <id|name>",
            "stop <id|name>",
            "reboot <id|name>",
            "deallocate <id|name>",
            "create",
            "delete <id|name>",
        ],
        flags: [
            ["start", "--no-wait, --wait <seconds> (1-1200, default 600), --project, --region"],
            [
                "stop,deallocate",
                "--confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            ],
            ["reboot", "--hard, --confirm (preview without it), --project, --region"],
            [
                "create",
                "--name <name>, --machine-type <type>, (--image <image-id> --boot-volume-size <GB> | --boot-volume <volume-id|name>), --network <id|name>, --security-group <id|name> (repeatable; default group when omitted), --keypair <name>, --availability-zone <zone>, --boot-volume-performance-class <class>, --delete-boot-volume-with-server (with --image), --label <key=value> (repeatable), --user-data-file <path> (content is never shown), --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            ],
            [
                "delete",
                "--confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            ],
        ],
        notes: [
            "create, stop, reboot, deallocate and delete preview what they would do until --confirm is given; start runs directly (it cannot destroy anything) and is a no-op on a running server. create is a no-op when a server with that name exists; billing starts when a server is created. Servers and security groups managed by SKE or a load balancer are refused.",
        ],
        examples: [
            "stackit-axi server stop web-1",
            "stackit-axi server stop web-1 --confirm",
            "stackit-axi server start web-1",
            "stackit-axi server create --name web-2 --machine-type g2i.1 --image <image-id> --boot-volume-size 64 --network backend --keypair deploy",
            "stackit-axi server delete web-2 --confirm",
        ],
    },
);
