// Volume writes; the preview, no-op and wait behavior follows hetzner-axi (MIT).
import { bool, expectPositionals, type FlagSpec, flags, intFlag, parseArgs, requireFlag } from "../args.js";
import { CONTEXT_FLAGS, contextFlags, requireProject, resolveContext } from "../context.js";
import { usageError } from "../errors.js";
import { block, dig, helpBlock, type Json, obj, orDash, out, shellQuote, str } from "../render.js";
import { fetchList, findOne, formatLabels, idOf, resourceHelp, type WriteHandler } from "../resources.js";
import {
    assertUnmanaged,
    CONFIRM_FLAG,
    currentStateHelp,
    LABEL_FLAG,
    labelsArg,
    named,
    optionalPassable,
    parseLabels,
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
import { SERVER, VOLUME, VOLUME_FIELDS } from "./iaas.js";

const VOLUME_NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/;
const AVAILABILITY_ZONE = /^[a-z]{2}\d{2}-[a-z0-9]+$/;

async function volumeCreate(args: string[]): Promise<string> {
    const command = "stackit-axi volume create";
    const usage = `${command} --name <name> --size <GB> --availability-zone <zone> [--performance-class <class>] [--description <text>] [--label k=v]... [--confirm] [--no-wait|--wait <seconds>]`;
    const specs: FlagSpec[] = [
        ...CONTEXT_FLAGS,
        CONFIRM_FLAG,
        ...WAIT_FLAGS,
        LABEL_FLAG,
        { name: "--name" },
        { name: "--size" },
        { name: "--availability-zone" },
        { name: "--performance-class" },
        { name: "--description" },
    ];
    const parsed = parseArgs(args, specs, command);
    expectPositionals(parsed, 0, 0, usage);
    const name = requireFlag(parsed, "--name", usage);
    if (!VOLUME_NAME.test(name)) {
        throw usageError(`invalid volume name '${name}' - use letters, digits, '.', '_' and '-' (1-63 characters)`);
    }
    requireFlag(parsed, "--size", usage);
    const size = intFlag(parsed, "--size", 0, { min: 1, max: 10000 });
    const zone = requireFlag(parsed, "--availability-zone", usage);
    if (!AVAILABILITY_ZONE.test(zone)) {
        throw usageError(`invalid --availability-zone '${zone}' - expected a zone like eu01-1`);
    }
    const performanceClass = optionalPassable(parsed, "--performance-class");
    const description = optionalPassable(parsed, "--description");
    const labels = parseLabels(flags(parsed, "--label"));
    const labelsValue = labelsArg(labels);
    const seconds = waitSeconds(parsed);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const existing = (await fetchList(VOLUME, context, project)).find((item) => str(item["name"]) === name);
    if (existing !== undefined) {
        return out(
            block({
                volume: name,
                id: idOf(existing),
                size_gb: existing["size"] ?? null,
                server: str(existing["serverId"]) || "detached",
                result: "already exists (no-op)",
            }),
            helpBlock([showHint("volume", idOf(existing), context)]),
        );
    }
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                name,
                size_gb: size,
                availability_zone: zone,
                performance_class: performanceClass ?? "default",
                ...(description === undefined ? {} : { description }),
                ...(labelsValue === undefined ? {} : { labels: formatLabels(labels) }),
            },
            rerunCommand(command, args, specs),
            ["Billing starts when the volume is created"],
        );
    }
    const created = await runWrite({
        command: "volume create",
        flags: {
            "--name": name,
            "--size": String(size),
            "--availability-zone": zone,
            ...(performanceClass === undefined ? {} : { "--performance-class": performanceClass }),
            ...(description === undefined ? {} : { "--description": description }),
            ...(labelsValue === undefined ? {} : { "--labels": labelsValue }),
        },
        switches: ["--assume-yes", ...waitSwitches(seconds)],
        project,
        region: context.region,
        ...timeoutOption(seconds),
        failure: {
            service: VOLUME.service,
            timeoutHelp: waitTimeoutHelp(showCommand("volume", name, context)),
            conflictHelp: [`Run \`stackit-axi volume list${context.carry}\` to see the current state`],
        },
    });
    const id = str(obj(created)["id"]);
    return out(
        block({ volume: name, id: orDash(id), result: waitText("create", seconds) }),
        helpBlock([showHint("volume", id === "" ? name : id, context)]),
    );
}

/** The volume's server when it is attached, else undefined. */
function attachedTo(volume: Json): string | undefined {
    return str(volume["serverId"]) || undefined;
}

async function volumeDelete(args: string[]): Promise<string> {
    const command = "stackit-axi volume delete";
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG, ...WAIT_FLAGS];
    const parsed = parseArgs(args, specs, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, `${command} <id|name> [--confirm] [--no-wait|--wait <seconds>]`);
    const seconds = waitSeconds(parsed);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const volume = await findOne(VOLUME, ref, context, project);
    assertUnmanaged("volume", volume);
    const name = str(volume["name"]);
    const id = idOf(volume);
    const serverId = attachedTo(volume);
    if (serverId !== undefined) {
        throw usageError(`${name || id} is attached to server ${serverId}; detach it first`, [
            `Run \`stackit-axi volume detach ${shellQuote(id)}${context.carry}\``,
        ]);
    }
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                volume: orDash(name),
                id,
                size_gb: volume["size"] ?? null,
                status: orDash(volume["status"]),
                effect: "deletes the volume and its data permanently",
            },
            rerunCommand(command, args, specs, [id]),
        );
    }
    const show = showCommand("volume", id, context);
    await runWrite({
        command: "volume delete",
        positionals: [id],
        switches: ["--assume-yes", ...waitSwitches(seconds)],
        project,
        region: context.region,
        ...timeoutOption(seconds),
        failure: {
            service: VOLUME.service,
            target: `volume '${id}'`,
            listCommand: `stackit-axi volume list${context.carry}`,
            timeoutHelp: waitTimeoutHelp(show),
            conflictHelp: currentStateHelp("volume", id, context),
        },
    });
    // A finished delete leaves nothing to show.
    const next = seconds === 0 ? show : `stackit-axi volume list${context.carry}`;
    return out(
        block({ volume: orDash(name), id, result: waitText("delete", seconds) }),
        helpBlock([`Run \`${next}\``]),
    );
}

async function volumeAttach(args: string[]): Promise<string> {
    const command = "stackit-axi volume attach";
    const usage = `${command} <id|name> --server <id|name> [--delete-on-termination] [--confirm]`;
    const specs: FlagSpec[] = [
        ...CONTEXT_FLAGS,
        CONFIRM_FLAG,
        { name: "--server" },
        { name: "--delete-on-termination", boolean: true },
    ];
    const parsed = parseArgs(args, specs, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, usage);
    const serverRef = requireFlag(parsed, "--server", usage);
    const deleteOnTermination = bool(parsed, "--delete-on-termination");
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const volume = await findOne(VOLUME, ref, context, project);
    assertUnmanaged("volume", volume);
    const server = await findOne(SERVER, serverRef, context, project);
    assertUnmanaged("server", server);
    const name = str(volume["name"]);
    const id = idOf(volume);
    const serverName = str(server["name"]);
    const serverId = idOf(server);
    const target = named(serverName, serverId);
    const current = attachedTo(volume);
    if (current === serverId) {
        return out(
            block({ volume: orDash(name), id, server: target, result: `already attached to ${serverName} (no-op)` }),
            helpBlock([showHint("volume", id, context)]),
        );
    }
    if (current !== undefined) {
        throw usageError(`${name || id} is attached to server ${current}; detach it first`, [
            `Run \`stackit-axi volume detach ${shellQuote(id)}${context.carry}\``,
        ]);
    }
    const volumeZone = str(volume["availabilityZone"]);
    const serverZone = str(server["availabilityZone"]);
    if (volumeZone !== "" && serverZone !== "" && volumeZone !== serverZone) {
        throw usageError(`volume is in ${volumeZone}, server ${serverName} in ${serverZone}`);
    }
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                volume: orDash(name),
                id,
                server: target,
                delete_on_termination: deleteOnTermination ? "yes - deleted with the server" : "no",
                effect: "attaches the volume as an additional disk; the OS sees a new block device",
            },
            rerunCommand(command, args, specs, [id], { "--server": serverId }),
        );
    }
    await runWrite({
        command: "server volume attach",
        positionals: [id],
        flags: { "--server-id": serverId },
        switches: ["--assume-yes", ...(deleteOnTermination ? ["--delete-on-termination"] : [])],
        project,
        region: context.region,
        failure: {
            service: VOLUME.service,
            target: `volume '${id}'`,
            listCommand: `stackit-axi volume list${context.carry}`,
            conflictHelp: currentStateHelp("volume", id, context),
        },
    });
    return out(
        block({ volume: orDash(name), id, server: target, result: "attached" }),
        helpBlock([showHint("volume", id, context)]),
    );
}

async function volumeDetach(args: string[]): Promise<string> {
    const command = "stackit-axi volume detach";
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG];
    const parsed = parseArgs(args, specs, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, `${command} <id|name> [--confirm]`);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const volume = await findOne(VOLUME, ref, context, project);
    assertUnmanaged("volume", volume);
    const name = str(volume["name"]);
    const id = idOf(volume);
    const serverId = attachedTo(volume);
    if (serverId === undefined) {
        return out(
            block({ volume: orDash(name), id, server: "detached", result: "already detached (no-op)" }),
            helpBlock([showHint("volume", id, context)]),
        );
    }
    const server = await findOne(SERVER, serverId, context, project);
    assertUnmanaged("server", server);
    const serverName = str(server["name"]);
    if (str(dig(server, "bootVolume", "id")) === id) {
        throw usageError(`${name || id} is the boot volume of server ${serverName}; it cannot be detached`);
    }
    const target = named(serverName, idOf(server));
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                volume: orDash(name),
                id,
                server: target,
                effect: "detaches the volume; unmount it in the OS first or data may be lost",
            },
            rerunCommand(command, args, specs, [id]),
        );
    }
    await runWrite({
        command: "server volume detach",
        positionals: [id],
        flags: { "--server-id": idOf(server) },
        switches: ["--assume-yes"],
        project,
        region: context.region,
        failure: {
            service: VOLUME.service,
            target: `volume '${id}'`,
            listCommand: `stackit-axi volume list${context.carry}`,
            conflictHelp: currentStateHelp("volume", id, context),
        },
    });
    return out(
        block({ volume: orDash(name), id, server: target, result: "detached" }),
        helpBlock([showHint("volume", id, context)]),
    );
}

export const VOLUME_WRITES: Readonly<Record<string, WriteHandler>> = {
    create: volumeCreate,
    delete: volumeDelete,
    attach: volumeAttach,
    detach: volumeDetach,
};

export const VOLUME_HELP = resourceHelp(
    "volume",
    "<id|name>",
    "server is the attached server ID or 'detached'; the list adds total_gb and attached/detached counts.",
    VOLUME_FIELDS,
    ["stackit-axi volume list", "stackit-axi volume show data-1", "stackit-axi volume list --full --limit 10"],
    {
        subcommands: [
            "create --name <name> --size <GB> --availability-zone <zone>",
            "delete <id|name>",
            "attach <id|name> --server <id|name>",
            "detach <id|name>",
        ],
        flags: [
            [
                "create",
                "--name <name>, --size <1-10000 GB>, --availability-zone <zone, e.g. eu01-1> (all required), --performance-class <class>, --description <text>, --label <key=value> (repeatable), --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            ],
            [
                "delete",
                "--confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            ],
            [
                "attach",
                "--server <id|name> (required), --delete-on-termination, --confirm (preview without it), --project, --region",
            ],
            ["detach", "--confirm (preview without it), --project, --region"],
        ],
        notes: [
            "create, delete, attach and detach preview what they would do until --confirm is given; create is a no-op when a volume with that name exists. attach and detach take effect at once and have no wait flags. Volumes and servers managed by SKE or a load balancer are refused.",
            "delete needs a detached volume and removes its data permanently; detach refuses the boot volume of a server.",
        ],
        examples: [
            "stackit-axi volume create --name data-1 --size 100 --availability-zone eu01-1",
            "stackit-axi volume create --name data-1 --size 100 --availability-zone eu01-1 --confirm",
            "stackit-axi volume attach data-1 --server web-1 --confirm",
            "stackit-axi volume detach data-1",
            "stackit-axi volume delete data-1 --confirm",
        ],
    },
);
