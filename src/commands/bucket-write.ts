import { bool, expectPositionals, type FlagSpec, parseArgs } from "../args.js";
import { CONTEXT_FLAGS, contextFlags, requireProject, resolveContext } from "../context.js";
import { usageError } from "../errors.js";
import { block, helpBlock, orDash, out, str } from "../render.js";
import { fetchList, findOne, resourceHelp, type WriteHandler } from "../resources.js";
import {
    CONFIRM_FLAG,
    preview,
    rerunCommand,
    runWrite,
    showCommand,
    timeoutOption,
    WAIT_FLAGS,
    waitSeconds,
    waitSwitches,
    waitText,
    waitTimeoutHelp,
} from "../write.js";
import { BUCKET_FIELDS, OBJECT_STORAGE } from "./services.js";

const BUCKET_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const OBJECT_LOCK_FLAG: FlagSpec = { name: "--object-lock", boolean: true };

async function bucketCreate(args: string[]): Promise<string> {
    const command = "stackit-axi object-storage create";
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG, ...WAIT_FLAGS, OBJECT_LOCK_FLAG];
    const parsed = parseArgs(args, specs, command);
    const [name = ""] = expectPositionals(parsed, 1, 1, `${command} <bucket> [--object-lock] [--confirm]`);
    const seconds = waitSeconds(parsed);
    if (!BUCKET_NAME.test(name)) {
        throw usageError(`invalid bucket name '${name}'`, [
            "A bucket name has 3-63 characters: lowercase letters, digits and hyphens, starting and ending with a letter or digit",
        ]);
    }
    const lock = bool(parsed, "--object-lock");
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const show = showCommand("object-storage", name, context);
    const existing = (await fetchList(OBJECT_STORAGE, context, project)).find((b) => str(b["name"]) === name);
    if (existing !== undefined) {
        return out(
            block({
                bucket: name,
                region: orDash(existing["region"]),
                url: orDash(existing["urlVirtualHostedStyle"]),
                result: "already exists (no-op)",
            }),
            helpBlock([`Run \`${show}\``]),
        );
    }
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                bucket: name,
                object_lock: lock ? "enabled - cannot be disabled later" : "disabled",
                effect: "creates the bucket; bucket names are global across StackIT, so a name taken elsewhere fails with a conflict",
            },
            rerunCommand(command, args, specs),
        );
    }
    await runWrite({
        command: "object-storage bucket create",
        positionals: [name],
        switches: ["--assume-yes", ...(lock ? ["--object-lock-enabled"] : []), ...waitSwitches(seconds)],
        project,
        region: context.region,
        ...timeoutOption(seconds),
        failure: {
            service: "Object Storage",
            timeoutHelp: waitTimeoutHelp(show),
            conflictHelp: ["Bucket names are global across StackIT; choose another name", `Run \`${show}\``],
        },
    });
    return out(
        block({ bucket: name, region: context.region, result: waitText("create", seconds) }),
        helpBlock([`Run \`${show}\``]),
    );
}

async function bucketDelete(args: string[]): Promise<string> {
    const command = "stackit-axi object-storage delete";
    const specs: FlagSpec[] = [...CONTEXT_FLAGS, CONFIRM_FLAG, ...WAIT_FLAGS];
    const parsed = parseArgs(args, specs, command);
    const [ref = ""] = expectPositionals(parsed, 1, 1, `${command} <bucket> [--confirm]`);
    const seconds = waitSeconds(parsed);
    const context = await resolveContext(contextFlags(parsed));
    const project = requireProject(context);
    const bucket = await findOne(OBJECT_STORAGE, ref, context, project);
    const name = str(bucket["name"]) || ref;
    const url = orDash(bucket["urlVirtualHostedStyle"]);
    const show = showCommand("object-storage", name, context);
    if (!bool(parsed, "--confirm")) {
        return preview(
            context,
            project,
            command,
            {
                bucket: name,
                url,
                effect: "deletes the bucket permanently; StackIT refuses a bucket that still holds objects",
            },
            rerunCommand(command, args, specs),
        );
    }
    await runWrite({
        command: "object-storage bucket delete",
        positionals: [name],
        switches: ["--assume-yes", ...waitSwitches(seconds)],
        project,
        region: context.region,
        ...timeoutOption(seconds),
        failure: {
            service: "Object Storage",
            target: `bucket '${name}'`,
            listCommand: `stackit-axi object-storage list${context.carry}`,
            timeoutHelp: waitTimeoutHelp(show),
            conflictHelp: [
                "Empty the bucket first (with an S3 client and Object Storage credentials)",
                `Run \`${show}\``,
            ],
        },
    });
    return out(
        block({ bucket: name, result: waitText("delete", seconds) }),
        helpBlock([`Run \`stackit-axi object-storage list${context.carry}\``]),
    );
}

export const OBJECT_STORAGE_WRITES: Readonly<Record<string, WriteHandler>> = {
    create: bucketCreate,
    delete: bucketDelete,
};

export const OBJECT_STORAGE_HELP = resourceHelp(
    "object-storage",
    "<bucket>",
    "Wraps `stackit object-storage bucket list|describe`; buckets are addressed by name. Objects and credentials are not listed.",
    BUCKET_FIELDS,
    ["stackit-axi object-storage list", "stackit-axi object-storage show my-bucket"],
    {
        subcommands: ["create <bucket>", "delete <bucket>"],
        flags: [
            [
                "create",
                "--object-lock (cannot be disabled later), --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            ],
            [
                "delete",
                "--confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            ],
        ],
        notes: [
            "create and delete preview what they would do until --confirm is given. Bucket names are global across StackIT (3-63 characters: a-z, 0-9, -). delete is refused by StackIT while the bucket holds objects.",
        ],
        examples: [
            "stackit-axi object-storage create my-bucket",
            "stackit-axi object-storage create my-bucket --object-lock --confirm",
            "stackit-axi object-storage delete my-bucket --confirm",
        ],
    },
);
