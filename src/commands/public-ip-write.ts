// Public IP writes; the preview and no-op behavior follows hetzner-axi (MIT).
import { bool, expectPositionals, type FlagSpec, flags, parseArgs, requireFlag } from "../args.js";
import { CONTEXT_FLAGS, contextFlags, requireProject, resolveContext } from "../context.js";
import { usageError } from "../errors.js";
import { arr, block, helpBlock, type Json, obj, orDash, out, shellQuote, str } from "../render.js";
import { fetchList, findOne, formatLabels, idOf, resourceHelp, type WriteHandler } from "../resources.js";
import {
    assertUnmanaged,
    CONFIRM_FLAG,
    currentStateHelp,
    LABEL_FLAG,
    labelsArg,
    named,
    parseLabels,
    preview,
    rerunCommand,
    runWrite,
    showHint,
} from "../write.js";
import { PUBLIC_IP, PUBLIC_IP_FIELDS, SERVER } from "./iaas.js";

function nicIds(server: Json): string[] {
    return arr(server["nics"])
        .map((nic) => str(obj(nic)["nicId"]))
        .filter((nicId) => nicId !== "");
}

/** The public IPs already on the server's network interfaces. */
function publicIpsOf(server: Json): string[] {
    return [
        ...new Set(
            arr(server["nics"])
                .map((nic) => str(obj(nic)["publicIp"]))
                .filter((ip) => ip !== ""),
        ),
    ];
}

async function publicIpCreate(args: string[]): Promise<string> {
    const command = "stackit-axi public-ip create";
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG, LABEL_FLAG];
    const parsed = parseArgs(args, specs, command);
    expectPositionals(parsed, 0, 0, `${command} [--label k=v]... [--confirm]`);
    const labels = parseLabels(flags(parsed, "--label"));
    const labelsValue = labelsArg(labels);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                public_ip: "new",
                ...(labelsValue === undefined ? {} : { labels: formatLabels(labels) }),
                effect: "allocates a new public IPv4 address; it is billed while it exists",
            },
            rerunCommand(command, args, specs),
        );
    }
    const created = obj(
        await runWrite({
            command: "public-ip create",
            ...(labelsValue === undefined ? {} : { flags: { "--labels": labelsValue } }),
            switches: ["--assume-yes"],
            project,
            region: context.region,
            failure: {
                service: PUBLIC_IP.service,
                timeoutHelp: [
                    "Do not retry blindly: StackIT may have allocated the address",
                    `Run \`stackit-axi public-ip list${context.carry}\` and check before creating another`,
                ],
                conflictHelp: [`Run \`stackit-axi public-ip list${context.carry}\` to see the current state`],
            },
        }),
    );
    const id = str(created["id"]);
    return out(
        block({ public_ip: orDash(created["ip"]), id: orDash(id), result: "created" }),
        helpBlock([
            id === "" ? `Run \`stackit-axi public-ip list${context.carry}\`` : showHint("public-ip", id, context),
        ]),
    );
}

async function publicIpDelete(args: string[]): Promise<string> {
    const command = "stackit-axi public-ip delete";
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG];
    const parsed = parseArgs(args, specs, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, `${command} <id> [--confirm]`);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const publicIp = await findOne(PUBLIC_IP, ref, context, project);
    assertUnmanaged("public IP", publicIp);
    const ip = str(publicIp["ip"]);
    const id = idOf(publicIp);
    const nic = str(publicIp["networkInterface"]);
    if (nic !== "") {
        throw usageError(`${ip || id} is associated with network interface ${nic}; disassociate it first`, [
            `Run \`stackit-axi public-ip disassociate ${shellQuote(id)}${context.carry}\``,
        ]);
    }
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                public_ip: orDash(ip),
                id,
                effect: "releases the address permanently; it cannot be got back",
            },
            rerunCommand(command, args, specs, [id]),
        );
    }
    await runWrite({
        command: "public-ip delete",
        positionals: [id],
        switches: ["--assume-yes"],
        project,
        region: context.region,
        failure: {
            service: PUBLIC_IP.service,
            target: `public IP '${id}'`,
            listCommand: `stackit-axi public-ip list${context.carry}`,
            conflictHelp: currentStateHelp("public-ip", id, context),
        },
    });
    return out(
        block({ public_ip: orDash(ip), id, result: "deleted" }),
        helpBlock([`Run \`stackit-axi public-ip list${context.carry}\``]),
    );
}

async function publicIpAssociate(args: string[]): Promise<string> {
    const command = "stackit-axi public-ip associate";
    const usage = `${command} <id> --server <id|name> [--confirm]`;
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG, { name: "--server" }];
    const parsed = parseArgs(args, specs, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, usage);
    const serverRef = requireFlag(parsed, "--server", usage);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const publicIp = await findOne(PUBLIC_IP, ref, context, project);
    assertUnmanaged("public IP", publicIp);
    const server = await findOne(SERVER, serverRef, context, project);
    assertUnmanaged("server", server);
    const ip = str(publicIp["ip"]);
    const id = idOf(publicIp);
    const serverName = str(server["name"]);
    const serverId = idOf(server);
    const target = named(serverName, serverId);
    const nics = nicIds(server);
    if (nics.length === 0) {
        throw usageError(`${serverName} has no network interface to associate ${ip || id} with`, [
            `${showHint("server", serverId, context)} to see its networks`,
        ]);
    }
    const nic = str(publicIp["networkInterface"]);
    if (nic !== "") {
        if (nics.includes(nic)) {
            return out(
                block({
                    public_ip: orDash(ip),
                    id,
                    server: target,
                    result: `already associated with ${serverName} (no-op)`,
                }),
                helpBlock([showHint("public-ip", id, context)]),
            );
        }
        throw usageError(`${ip || id} is associated with network interface ${nic}; disassociate it first`, [
            `Run \`stackit-axi public-ip disassociate ${shellQuote(id)}${context.carry}\``,
        ]);
    }
    if (!bool(parsed, "--confirm")) {
        const current = publicIpsOf(server);
        return preview(
            context,
            project,
            command,
            {
                public_ip: orDash(ip),
                id,
                server: target,
                ...(current.length === 0 ? {} : { current_public_ip: current.join(", ") }),
                effect: `makes the server reachable at ${ip || id}; its security groups decide which ports are open`,
            },
            rerunCommand(command, args, specs, [id], { "--server": serverId }),
            current.length === 0 ? [] : ["The server already has a public IP; check that this is intended"],
        );
    }
    await runWrite({
        command: "server public-ip attach",
        positionals: [id],
        flags: { "--server-id": serverId },
        switches: ["--assume-yes"],
        project,
        region: context.region,
        failure: {
            service: PUBLIC_IP.service,
            target: `public IP '${id}'`,
            listCommand: `stackit-axi public-ip list${context.carry}`,
            conflictHelp: currentStateHelp("public-ip", id, context),
        },
    });
    return out(
        block({ public_ip: orDash(ip), id, server: target, result: "associated" }),
        helpBlock([showHint("public-ip", id, context)]),
    );
}

async function publicIpDisassociate(args: string[]): Promise<string> {
    const command = "stackit-axi public-ip disassociate";
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG];
    const parsed = parseArgs(args, specs, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, `${command} <id> [--confirm]`);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const publicIp = await findOne(PUBLIC_IP, ref, context, project);
    assertUnmanaged("public IP", publicIp);
    const ip = str(publicIp["ip"]);
    const id = idOf(publicIp);
    const nic = str(publicIp["networkInterface"]);
    if (nic === "") {
        return out(
            block({ public_ip: orDash(ip), id, result: "not associated (no-op)" }),
            helpBlock([showHint("public-ip", id, context)]),
        );
    }
    const owner = (await fetchList(SERVER, context, project)).find((server) => nicIds(server).includes(nic));
    if (owner !== undefined) assertUnmanaged("server", owner);
    const attachedToText =
        owner === undefined
            ? `network interface ${nic} (not a server NIC)`
            : `server ${named(str(owner["name"]), idOf(owner))}, nic ${nic}`;
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                public_ip: orDash(ip),
                id,
                attached_to: attachedToText,
                effect: `the address is removed from the interface; connections to ${ip || id} drop`,
            },
            rerunCommand(command, args, specs, [id]),
        );
    }
    // disassociate prints a plain sentence on stdout even with `-o json`.
    await runWrite(
        {
            command: "public-ip disassociate",
            positionals: [id],
            switches: ["--assume-yes"],
            project,
            region: context.region,
            failure: {
                service: PUBLIC_IP.service,
                target: `public IP '${id}'`,
                listCommand: `stackit-axi public-ip list${context.carry}`,
                conflictHelp: currentStateHelp("public-ip", id, context),
            },
        },
        { ignoreOutput: true },
    );
    return out(
        block({ public_ip: orDash(ip), id, attached_to: "unassigned", result: "disassociated" }),
        helpBlock([showHint("public-ip", id, context)]),
    );
}

export const PUBLIC_IP_WRITES: Readonly<Record<string, WriteHandler>> = {
    create: publicIpCreate,
    delete: publicIpDelete,
    associate: publicIpAssociate,
    disassociate: publicIpDisassociate,
};

export const PUBLIC_IP_HELP = resourceHelp(
    "public-ip",
    "<id>",
    "attached_to is the network interface ID or 'unassigned'; the list counts unassigned IPs.",
    PUBLIC_IP_FIELDS,
    ["stackit-axi public-ip list", "stackit-axi public-ip show <public-ip-id>"],
    {
        subcommands: ["create", "delete <id>", "associate <id> --server <id|name>", "disassociate <id>"],
        flags: [
            ["create", "--label <key=value> (repeatable), --confirm (preview without it), --project, --region"],
            ["delete,disassociate", "--confirm (preview without it), --project, --region"],
            ["associate", "--server <id|name> (required), --confirm (preview without it), --project, --region"],
        ],
        notes: [
            "create, delete, associate and disassociate preview what they would do until --confirm is given; they take effect at once and have no wait flags. Public IPs and servers managed by SKE or a load balancer are refused. Public IPs are addressed by ID only.",
            "delete needs an unassociated address and releases it permanently; associate needs a server with a network interface.",
        ],
        examples: [
            "stackit-axi public-ip create",
            "stackit-axi public-ip create --label role=web --confirm",
            "stackit-axi public-ip associate <public-ip-id> --server web-1 --confirm",
            "stackit-axi public-ip disassociate <public-ip-id>",
            "stackit-axi public-ip delete <public-ip-id> --confirm",
        ],
    },
);
